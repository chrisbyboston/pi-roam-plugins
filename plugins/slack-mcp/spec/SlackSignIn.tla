---- MODULE SlackSignIn ----
\* Faithful TLA+ model of `plugins/slack-mcp/sign-ins.ts`:
\* - Single-account FIFO lane `inLine` serializes OAuth sign-in (`exchange`, `whoAmI`, `publish`), `signOut`,
\*   `cancelSignIn` drain, `remove` drain, and single-flight token renewal (`freshToken`).
\* - Supports up to `MaxSignIns` (2) sign-in attempts per run: sequential re-sign-in after sign-out or server
\*   deletion, as well as a second sign-in superseding an in-flight first attempt (`SignInSupersede`).
\* - Splits `publish` at `await makeThing` (`SignInReadRow` -> `SignInMakeServer`) so server deletion and
\*   `serverGone` can interleave while `makeThing` is in flight.
\* - `serverGone` runs outside `inLine`, reads `heldBy`, and retries if `grant` rotated before `change` commits.
\* - Leaves out that a replaced access token works at Slack until it expires (at most `EARLY_MS`): `serverGone` ending it
\*   too is held in test/e2e.test.ts.
\* - Models external Slack state: live grants (`slackGrants`) and single-use refresh tokens (`slackRefresh`).

EXTENDS Naturals, FiniteSets

CONSTANTS
    Grants,                  \* Distinct grants minted by Slack (e.g. {"g1", "g2", "g3"})
    RefreshCallers,          \* Concurrent callers of `freshToken` (e.g. {"r1", "r2"})
    MaxServerGen,            \* Max MCP server generations (e.g. 2)
    MaxSignIns,              \* Max sign-in attempts per run (e.g. 2)
    UsePublishServerCheck,   \* TRUE in real spec; FALSE in MutantNoPublishServerCheck (e2e.test.ts Bug 1)
    UsePostCommitCheck,      \* TRUE in real spec; FALSE in MutantNoPostCommitCheck
    UseCurrentServerCheck,   \* TRUE in real spec; FALSE in MutantStaleServerRead
    UseServerGoneGrantGuard, \* TRUE in real spec; FALSE in MutantNoServerGoneGrantGuard (e2e.test.ts Bug 2)
    UsePublishServerCleanup, \* TRUE in real spec; FALSE in MutantNoPublishServerCleanup (e2e.test.ts S1c)
    UsePublishVaultCleanup,  \* TRUE in real spec; FALSE in MutantNoPublishVaultCleanup (e2e.test.ts S1c vaultRecordsOf)
    UseAbortRevoke,          \* TRUE in real spec; FALSE in MutantNoAbortRevoke (e2e.test.ts S1b, S1c)
    UseCancelDrain,          \* TRUE in real spec; FALSE in MutantNoCancelDrain (e2e.test.ts S1c)
    UseRemoveDrain,          \* TRUE in real spec; FALSE in MutantNoRemoveDrain (e2e.test.ts S2)
    UseRefreshGrantGuard,    \* TRUE in real spec; FALSE in MutantNoRefreshGrantGuard (e2e.test.ts S3)
    UseRefreshInLine         \* TRUE in real spec; FALSE in MutantNoRefreshInLine (e2e.test.ts S4)

ServerGens == 0..MaxServerGen

VARIABLES
    accountLive,
    keptServer,
    keptGrant,
    vault,
    liveServer,
    serverGen,
    gonePending,
    goneActive,
    goneHeld,
    slackGrants,
    slackRefresh,
    usedGrants,
    grantExpired,
    renewalsThisExpiry,
    lane,
    attemptAborted,
    siCount,
    siQueued,
    siPhase,
    siGrant,
    siRowServer,
    siSrv,
    siNewlyNamed,
    siDone,
    cancelPhase,
    removePhase,
    rPhase,
    rOldGrant,
    rNewGrant,
    doubleRefreshFail

vars == <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
          slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
          lane, attemptAborted, siCount, siQueued, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
          cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

TypeOK ==
    /\ accountLive \in BOOLEAN
    /\ keptServer \in ServerGens
    /\ keptGrant \in {"none"} \cup Grants
    /\ vault \in SUBSET Grants
    /\ liveServer \in ServerGens
    /\ serverGen \in ServerGens
    /\ gonePending \in SUBSET (1..MaxServerGen)
    /\ goneActive \in ServerGens
    /\ goneHeld \in {"none"} \cup Grants
    /\ slackGrants \in SUBSET Grants
    /\ slackRefresh \in SUBSET Grants
    /\ usedGrants \in SUBSET Grants
    /\ grantExpired \in BOOLEAN
    /\ renewalsThisExpiry \in 0..2
    /\ lane \in {"none", "signin", "signout", "cancel", "remove"} \cup RefreshCallers
    /\ attemptAborted \in BOOLEAN
    /\ siCount \in 0..MaxSignIns
    /\ siQueued \in BOOLEAN
    /\ siPhase \in {"idle", "exchanged", "whoami", "read_row", "made", "made_server", "put_vault", "committed", "published"}
    /\ siGrant \in {"none"} \cup Grants
    /\ siRowServer \in ServerGens
    /\ siSrv \in ServerGens
    /\ siNewlyNamed \in BOOLEAN
    /\ siDone \in BOOLEAN
    /\ cancelPhase \in {"idle", "draining", "returned"}
    /\ removePhase \in {"idle", "draining", "done"}
    /\ rPhase \in [RefreshCallers -> {"idle", "locked", "refreshed", "put", "done"}]
    /\ rOldGrant \in [RefreshCallers -> {"none"} \cup Grants]
    /\ rNewGrant \in [RefreshCallers -> {"none"} \cup Grants]
    /\ doubleRefreshFail \in BOOLEAN

Init ==
    /\ accountLive = TRUE
    /\ keptServer = 0
    /\ keptGrant = "none"
    /\ vault = {}
    /\ liveServer = 0
    /\ serverGen = 0
    /\ gonePending = {}
    /\ goneActive = 0
    /\ goneHeld = "none"
    /\ slackGrants = {}
    /\ slackRefresh = {}
    /\ usedGrants = {}
    /\ grantExpired = FALSE
    /\ renewalsThisExpiry = 0
    /\ lane = "none"
    /\ attemptAborted = FALSE
    /\ siCount = 0
    /\ siQueued = FALSE
    /\ siPhase = "idle"
    /\ siGrant = "none"
    /\ siRowServer = 0
    /\ siSrv = 0
    /\ siNewlyNamed = FALSE
    /\ siDone = FALSE
    /\ cancelPhase = "idle"
    /\ removePhase = "idle"
    /\ rPhase = [r \in RefreshCallers |-> "idle"]
    /\ rOldGrant = [r \in RefreshCallers |-> "none"]
    /\ rNewGrant = [r \in RefreshCallers |-> "none"]
    /\ doubleRefreshFail = FALSE

ReleaseLane(owner) ==
    IF lane = owner THEN "none" ELSE lane

KeepOnlyVault(g) ==
    IF g = "none" THEN {} ELSE vault \cap {g}

\* --- OAuth Sign-in inside `inLine` (up to `MaxSignIns` attempts) ---

\* Start a fresh sign-in attempt (either directly when idle and signed out, or draining a queued superseding attempt).
SignInExchange(g) ==
    /\ siPhase = "idle"
    /\ accountLive
    /\ keptGrant = "none"
    /\ lane = "none"
    \* The lane is first in, first out: a cancel's drain that waits in it comes before a later sign-in.
    /\ cancelPhase /= "draining"
    /\ (siQueued \/ siCount < MaxSignIns)
    /\ g \in Grants \ usedGrants
    /\ lane' = "signin"
    /\ attemptAborted' = FALSE
    /\ siCount' = IF siQueued THEN siCount ELSE siCount + 1
    /\ siQueued' = FALSE
    /\ siPhase' = "exchanged"
    /\ siGrant' = g
    /\ siRowServer' = 0
    /\ siSrv' = 0
    /\ siNewlyNamed' = FALSE
    /\ siDone' = FALSE
    /\ cancelPhase' = IF cancelPhase = "returned" THEN "idle" ELSE cancelPhase
    /\ usedGrants' = usedGrants \cup {g}
    /\ slackGrants' = slackGrants \cup {g}
    /\ slackRefresh' = slackRefresh \cup {g}
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   grantExpired, renewalsThisExpiry, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* A second sign-in arrives while an earlier attempt is mid-flight: aborts the first and queues the second on `inLine`.
SignInSupersede ==
    /\ siPhase \in {"exchanged", "whoami", "read_row", "made", "made_server", "put_vault", "committed"}
    /\ accountLive
    /\ ~siQueued
    /\ siCount < MaxSignIns
    /\ attemptAborted' = TRUE
    /\ siCount' = siCount + 1
    /\ siQueued' = TRUE
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInWhoAmIOk ==
    /\ siPhase = "exchanged"
    /\ ~attemptAborted
    /\ siPhase' = "whoami"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInWhoAmIAborted ==
    /\ siPhase = "exchanged"
    /\ attemptAborted
    /\ siPhase' = "published"
    /\ siDone' = FALSE
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siGrant, siRowServer, siSrv, siNewlyNamed,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInPublishAbortedEarly ==
    /\ siPhase = "whoami"
    /\ (~accountLive \/ attemptAborted)
    /\ siPhase' = "published"
    /\ siDone' = FALSE
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siGrant, siRowServer, siSrv, siNewlyNamed,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* `publish` entry: reads `const row = kept(account)` and initiates `makeThing(McpServerKind)` (yields here!).
SignInReadRow ==
    /\ siPhase = "whoami"
    /\ accountLive
    /\ ~attemptAborted
    /\ siRowServer' = keptServer
    /\ siPhase' = "read_row"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siGrant, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* `makeThing` finishes (waits for any pending `serverGone` of the keyed server to finish first).
\* Notice: `serverGone` may have run while `siPhase = "read_row"`, clearing `keptServer` to 0 and aborting the attempt,
\* after which `makeThing` creates a replacement server (`liveServer = srv`)!
SignInMakeServer ==
    /\ siPhase = "read_row"
    /\ gonePending = {} /\ goneActive = 0
    /\ (liveServer = 0 => serverGen < MaxServerGen)
    /\ LET nextGen == IF liveServer = 0 THEN serverGen + 1 ELSE serverGen
           srv     == IF liveServer = 0 THEN nextGen ELSE liveServer
       IN /\ serverGen' = nextGen
          /\ liveServer' = srv
          /\ siSrv' = srv
          /\ siNewlyNamed' = (UsePublishServerCheck /\ keptServer /= srv)
          /\ siPhase' = "made"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siGrant, siRowServer, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* `change(account, { server }, ctx, current)`: a transaction of its own. The server may have been deleted since it was
\* made, and `serverGone` have come and gone for an account that did not name it yet.
SignInNameServer ==
    /\ siPhase = "made"
    /\ keptServer' = IF UsePublishServerCheck /\ accountLive /\ ~attemptAborted THEN siSrv ELSE keptServer
    /\ siPhase' = "made_server"
    /\ UNCHANGED <<accountLive, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* If `publish` did not have a named server after `makeThing` (e.g. aborted before `change({ server })`), skip `secrets.put`.
SignInSkipVault ==
    /\ siPhase = "made_server"
    /\ UsePublishServerCheck
    /\ keptServer /= siSrv
    /\ siDone' = FALSE
    /\ LET shouldRemove ==
               UsePublishServerCleanup /\ liveServer = siSrv /\
               (IF UseCurrentServerCheck THEN keptServer /= siSrv ELSE siRowServer = 0)
       IN liveServer' = IF shouldRemove THEN 0 ELSE liveServer
    /\ vault' = IF accountLive /\ UsePublishVaultCleanup THEN KeepOnlyVault(keptGrant) ELSE vault
    /\ siPhase' = "published"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siGrant, siRowServer, siSrv, siNewlyNamed,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInPutVault ==
    /\ siPhase = "made_server"
    /\ (~UsePublishServerCheck \/ keptServer = siSrv)
    /\ vault' = vault \cup {siGrant}
    /\ siPhase' = "put_vault"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* The transaction that signs in, if the attempt still stands and the account still names the server.
SignInCommitPublish ==
    /\ siPhase = "put_vault"
    /\ LET ok == accountLive /\ ~attemptAborted /\ (UsePublishServerCheck => keptServer = siSrv)
       IN /\ keptServer' = IF ok THEN siSrv ELSE keptServer
          /\ keptGrant' = IF ok THEN siGrant ELSE keptGrant
          /\ siDone' = ok
          /\ grantExpired' = IF ok THEN FALSE ELSE grantExpired
          /\ renewalsThisExpiry' = IF ok THEN 0 ELSE renewalsThisExpiry
          /\ siPhase' = "committed"
    /\ UNCHANGED <<accountLive, vault, liveServer, serverGen, gonePending, goneActive, goneHeld, slackGrants, slackRefresh,
                   usedGrants, lane, attemptAborted, siCount, siQueued, siGrant, siRowServer, siSrv, siNewlyNamed,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* After it: `nameOf` asks whether the server still exists, and a sign-in whose server is gone is taken back. Then the
\* `finally`: a server the account doesn't name goes, and `keepOnly` drops what the account doesn't name.
SignInCheckServer ==
    /\ siPhase = "committed"
    /\ LET back       == UsePublishServerCheck /\ UsePostCommitCheck /\ siDone /\ liveServer /= siSrv
           done       == siDone /\ ~back
           clear      == back /\ keptServer = siSrv
           grantNow   == IF clear THEN "none" ELSE keptGrant
           unname     == ~done /\ siNewlyNamed /\ keptServer = siSrv /\ grantNow = "none"
           serverNow  == IF clear \/ unname THEN 0 ELSE keptServer
           shouldRemove ==
               UsePublishServerCleanup /\ ~done /\ liveServer = siSrv /\
               (IF UseCurrentServerCheck THEN serverNow /= siSrv ELSE siRowServer = 0)
       IN /\ siDone' = done
          /\ keptServer' = serverNow
          /\ keptGrant' = grantNow
          /\ grantExpired' = IF clear THEN FALSE ELSE grantExpired
          /\ renewalsThisExpiry' = IF clear THEN 0 ELSE renewalsThisExpiry
          /\ liveServer' = IF shouldRemove THEN 0 ELSE liveServer
          /\ vault' = IF accountLive /\ (done \/ UsePublishVaultCleanup) THEN KeepOnlyVault(grantNow) ELSE vault
          /\ siPhase' = "published"
    /\ UNCHANGED <<accountLive, serverGen, gonePending, goneActive, goneHeld, slackGrants, slackRefresh, usedGrants,
                   lane, attemptAborted, siCount, siQueued, siGrant, siRowServer, siSrv, siNewlyNamed,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInFinish ==
    /\ siPhase = "published"
    /\ slackGrants' = IF UseAbortRevoke /\ ~siDone THEN slackGrants \ {siGrant} ELSE slackGrants
    /\ lane' = ReleaseLane("signin")
    /\ siPhase' = "idle"
    /\ siGrant' = "none"
    /\ siRowServer' = 0
    /\ siSrv' = 0
    /\ siNewlyNamed' = FALSE
    /\ siDone' = FALSE
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   attemptAborted, siCount, siQueued,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* --- Cancel sign-in ---

CancelStart ==
    /\ cancelPhase = "idle"
    /\ siPhase \in {"exchanged", "whoami", "read_row", "made", "made_server", "put_vault", "committed"}
    /\ attemptAborted' = TRUE
    /\ siQueued' = FALSE
    /\ cancelPhase' = IF UseCancelDrain THEN "draining" ELSE "returned"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, siCount, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

CancelDrain ==
    /\ cancelPhase = "draining"
    /\ lane = "none"
    /\ cancelPhase' = "returned"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* --- Sign-out ---

SignOut ==
    /\ accountLive
    /\ keptGrant /= "none"
    /\ lane = "none"
    /\ attemptAborted' = TRUE
    /\ siQueued' = FALSE
    /\ slackGrants' = slackGrants \ {keptGrant}
    /\ keptGrant' = "none"
    /\ vault' = {}
    /\ grantExpired' = FALSE
    /\ renewalsThisExpiry' = 0
    /\ UNCHANGED <<accountLive, keptServer, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackRefresh, usedGrants, lane, siCount, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* --- External MCP server deletion + non-lane `serverGone` (split at `await heldBy`) ---

DeleteMcpServer ==
    /\ liveServer > 0
    /\ gonePending' = gonePending \cup {liveServer}
    /\ liveServer' = 0
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, serverGen, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

ServerGoneReadHeld(g) ==
    /\ g \in gonePending
    /\ goneActive = 0
    /\ gonePending' = gonePending \ {g}
    /\ IF accountLive /\ keptServer = g
       THEN /\ attemptAborted' = TRUE
            /\ siQueued' = FALSE
            /\ goneActive' = g
            /\ goneHeld' = keptGrant
       ELSE UNCHANGED <<attemptAborted, siQueued, goneActive, goneHeld>>
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, siCount, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

ServerGoneCommitAndRevoke ==
    /\ goneActive > 0
    /\ IF UseServerGoneGrantGuard /\ accountLive /\ keptServer = goneActive /\ keptGrant /= goneHeld
       THEN /\ gonePending' = gonePending \cup {goneActive}
            /\ goneActive' = 0
            /\ goneHeld' = "none"
            /\ UNCHANGED <<keptServer, keptGrant, vault, grantExpired, renewalsThisExpiry, slackGrants>>
       ELSE /\ IF accountLive /\ keptServer = goneActive
               THEN /\ keptServer' = 0
                    /\ keptGrant' = "none"
                    /\ vault' = {}
                    /\ grantExpired' = FALSE
                    /\ renewalsThisExpiry' = 0
                    /\ slackGrants' = IF goneHeld /= "none" THEN slackGrants \ {goneHeld} ELSE slackGrants
               ELSE UNCHANGED <<keptServer, keptGrant, vault, grantExpired, renewalsThisExpiry, slackGrants>>
            /\ gonePending' = gonePending
            /\ goneActive' = 0
            /\ goneHeld' = "none"
    /\ UNCHANGED <<accountLive, liveServer, serverGen, slackRefresh, usedGrants,
                   lane, attemptAborted, siCount, siQueued, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* --- Account deletion ---

RemoveStart ==
    /\ removePhase = "idle"
    /\ accountLive
    /\ attemptAborted' = IF UseRemoveDrain THEN TRUE ELSE attemptAborted
    /\ siQueued' = IF UseRemoveDrain THEN FALSE ELSE siQueued
    /\ removePhase' = "draining"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, siCount, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

RemoveFinish ==
    /\ removePhase = "draining"
    /\ (UseRemoveDrain => lane = "none")
    /\ gonePending = {} /\ goneActive = 0
    /\ slackGrants' = IF keptGrant /= "none" THEN slackGrants \ {keptGrant} ELSE slackGrants
    /\ liveServer' = IF keptServer > 0 /\ liveServer = keptServer THEN 0 ELSE liveServer
    /\ accountLive' = FALSE
    /\ keptServer' = 0
    /\ keptGrant' = "none"
    /\ vault' = {}
    /\ grantExpired' = FALSE
    /\ renewalsThisExpiry' = 0
    /\ siQueued' = FALSE
    /\ removePhase' = "done"
    /\ UNCHANGED <<serverGen, gonePending, goneActive, goneHeld, slackRefresh, usedGrants,
                   lane, attemptAborted, siCount, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* --- Token expiry & single-flight renewal (`freshToken`) ---

TokenExpires ==
    /\ accountLive
    /\ keptGrant /= "none"
    /\ ~grantExpired
    /\ grantExpired' = TRUE
    /\ renewalsThisExpiry' = 0
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants,
                   lane, attemptAborted, siCount, siQueued, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

RefreshEnter(r) ==
    /\ rPhase[r] = "idle"
    /\ accountLive
    /\ keptGrant /= "none"
    /\ grantExpired
    /\ (UseRefreshInLine => lane = "none")
    /\ lane' = IF UseRefreshInLine THEN r ELSE lane
    /\ rOldGrant' = [rOldGrant EXCEPT ![r] = keptGrant]
    /\ rPhase' = [rPhase EXCEPT ![r] = "locked"]
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   attemptAborted, siCount, siQueued, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rNewGrant, doubleRefreshFail>>

RefreshAlreadyDone(r) ==
    /\ rPhase[r] = "locked"
    /\ (~accountLive \/ keptGrant = "none" \/ ~grantExpired)
    /\ lane' = ReleaseLane(r)
    /\ rPhase' = [rPhase EXCEPT ![r] = "done"]
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   attemptAborted, siCount, siQueued, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rOldGrant, rNewGrant, doubleRefreshFail>>

RefreshAtSlack(r, g) ==
    /\ rPhase[r] = "locked"
    /\ accountLive
    /\ keptGrant /= "none"
    /\ grantExpired
    /\ g \in Grants \ usedGrants
    /\ renewalsThisExpiry < 2
    /\ IF rOldGrant[r] \in slackRefresh
       THEN /\ slackRefresh' = (slackRefresh \ {rOldGrant[r]}) \cup {g}
            /\ slackGrants' = slackGrants \cup {g}
            /\ usedGrants' = usedGrants \cup {g}
            /\ rNewGrant' = [rNewGrant EXCEPT ![r] = g]
            /\ renewalsThisExpiry' = renewalsThisExpiry + 1
            /\ rPhase' = [rPhase EXCEPT ![r] = "refreshed"]
            /\ UNCHANGED <<lane, doubleRefreshFail>>
       ELSE /\ doubleRefreshFail' = TRUE
            /\ lane' = ReleaseLane(r)
            /\ rPhase' = [rPhase EXCEPT ![r] = "done"]
            /\ UNCHANGED <<slackRefresh, slackGrants, usedGrants, rNewGrant, renewalsThisExpiry>>
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   grantExpired, attemptAborted, siCount, siQueued, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rOldGrant>>

RefreshPutVault(r) ==
    /\ rPhase[r] = "refreshed"
    /\ vault' = vault \cup {rNewGrant[r]}
    /\ rPhase' = [rPhase EXCEPT ![r] = "put"]
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siCount, siQueued, siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rOldGrant, rNewGrant, doubleRefreshFail>>

RefreshCommit(r) ==
    /\ rPhase[r] = "put"
    /\ LET ok == accountLive /\ (UseRefreshGrantGuard => keptGrant = rOldGrant[r])
           nextGrant == IF ok THEN rNewGrant[r] ELSE keptGrant
       IN /\ keptGrant' = nextGrant
          /\ vault' = IF accountLive THEN KeepOnlyVault(nextGrant) ELSE vault
          /\ grantExpired' = IF ok THEN FALSE ELSE grantExpired
          /\ slackGrants' = IF ok THEN slackGrants \ {rOldGrant[r]} ELSE slackGrants \ {rNewGrant[r]}
          /\ lane' = ReleaseLane(r)
          /\ rPhase' = [rPhase EXCEPT ![r] = "done"]
    /\ UNCHANGED <<accountLive, keptServer, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackRefresh, usedGrants, renewalsThisExpiry, attemptAborted, siCount, siQueued,
                   siPhase, siGrant, siRowServer, siSrv, siNewlyNamed, siDone,
                   cancelPhase, removePhase, rOldGrant, rNewGrant, doubleRefreshFail>>

AllIdle ==
    /\ siPhase = "idle"
    /\ ~siQueued
    /\ cancelPhase \in {"idle", "returned"}
    /\ removePhase \in {"idle", "done"}
    /\ \A r \in RefreshCallers : rPhase[r] \in {"idle", "done"}
    /\ gonePending = {} /\ goneActive = 0
    /\ UNCHANGED vars

Next ==
    \/ AllIdle
    \/ \E g \in Grants : SignInExchange(g)
    \/ SignInSupersede
    \/ SignInWhoAmIOk
    \/ SignInWhoAmIAborted
    \/ SignInPublishAbortedEarly
    \/ SignInReadRow
    \/ SignInMakeServer
    \/ SignInNameServer
    \/ SignInSkipVault
    \/ SignInPutVault
    \/ SignInCommitPublish
    \/ SignInCheckServer
    \/ SignInFinish
    \/ CancelStart
    \/ CancelDrain
    \/ SignOut
    \/ DeleteMcpServer
    \/ \E g \in 1..MaxServerGen : ServerGoneReadHeld(g)
    \/ ServerGoneCommitAndRevoke
    \/ RemoveStart
    \/ RemoveFinish
    \/ TokenExpires
    \/ \E r \in RefreshCallers :
        \/ RefreshEnter(r)
        \/ RefreshAlreadyDone(r)
        \/ \E g \in Grants : RefreshAtSlack(r, g)
        \/ RefreshPutVault(r)
        \/ RefreshCommit(r)

Spec == Init /\ [][Next]_vars

\* --- Invariants ---

Quiescent ==
    /\ siPhase = "idle"
    /\ ~siQueued
    /\ cancelPhase \in {"idle", "returned"}
    /\ removePhase \in {"idle", "done"}
    /\ \A r \in RefreshCallers : rPhase[r] \in {"idle", "done"}
    /\ gonePending = {} /\ goneActive = 0

\* Signed in (at quiescence): vault holds exactly the named grant, Slack has it live, and its MCP server exists.
SignedInConsistent ==
    (Quiescent /\ accountLive /\ keptGrant /= "none") =>
        /\ keptServer /= 0
        /\ liveServer = keptServer
        /\ vault = {keptGrant}
        /\ slackGrants = {keptGrant}

\* Signed out (at quiescence): no grant in vault, no live grant at Slack, and no orphan unnamed MCP server.
SignedOutClean ==
    (Quiescent /\ accountLive /\ keptGrant = "none") =>
        /\ vault = {}
        /\ slackGrants = {}
        /\ (keptServer = 0 => liveServer = 0)

\* Deleted (at quiescence): no grant in vault, no live grant at Slack, and no MCP server remain.
DeletedClean ==
    (Quiescent /\ ~accountLive) =>
        /\ keptGrant = "none"
        /\ keptServer = 0
        /\ vault = {}
        /\ slackGrants = {}
        /\ liveServer = 0

\* Once `cancelSignIn` returns, the cancelled sign-in has already settled: no live Slack grant, and no orphan server.
\* A renewal under way is not its business: a cancel that came too late left the account signed in, and that goes on.
CancelReturnedClean ==
    (cancelPhase = "returned" /\ keptGrant = "none" /\ \A r \in RefreshCallers : rPhase[r] \in {"idle", "done"}) =>
        /\ siPhase = "idle"
        /\ slackGrants = {}
        /\ (keptServer = 0 => liveServer = 0)

\* At most one renewal per expiry, and single-use refresh tokens are never double-spent concurrently.
OneRenewalPerExpiry ==
    /\ renewalsThisExpiry <= 1
    /\ ~doubleRefreshFail

====
