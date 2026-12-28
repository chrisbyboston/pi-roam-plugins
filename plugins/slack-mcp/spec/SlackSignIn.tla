---- MODULE SlackSignIn ----
\* Faithful TLA+ model of `plugins/slack-mcp/sign-ins.ts`:
\* - Single-account FIFO lane `inLine` serializes OAuth sign-in (`exchange`, `whoAmI`, `publish`), `signOut`,
\*   `cancelSignIn` drain, `remove` drain, and single-flight token renewal (`freshToken`).
\* - `publish` names the MCP server before writing the grant to the vault (when `UsePublishServerCheck`), checks
\*   that the server still exists before and after committing, and rolls back a newly created server in `finally`
\*   (when `UsePublishServerCleanup`).
\* - `serverGone` runs outside `inLine` (to avoid deadlocking with `publish`'s `makeThing`/`remove` and `remove`'s
\*   lane drain), reads `heldBy`, and retries if `grant` rotated before `change` commits (when `UseServerGoneGrantGuard`).
\* - Models external Slack state: live grants (`slackGrants`) and single-use refresh tokens (`slackRefresh`).

EXTENDS Naturals, FiniteSets

CONSTANTS
    Grants,                  \* Distinct grants minted by Slack (e.g. {"g1", "g2", "g3"})
    RefreshCallers,          \* Concurrent callers of `freshToken` (e.g. {"r1", "r2"})
    MaxServerGen,            \* Max MCP server generations (e.g. 2)
    UsePublishServerCheck,   \* TRUE in real spec; FALSE in MutantNoPublishServerCheck (e2e.test.ts Bug 1 regression test)
    UseServerGoneGrantGuard, \* TRUE in real spec; FALSE in MutantNoServerGoneGrantGuard (e2e.test.ts Bug 2 regression test)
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
    siPhase,
    siGrant,
    siSrv,
    siHadServer,
    siDone,
    cancelPhase,
    removePhase,
    rPhase,
    rOldGrant,
    rNewGrant,
    doubleRefreshFail

vars == <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
          slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
          lane, attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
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
    /\ siPhase \in {"idle", "exchanged", "whoami", "made_server", "put_vault", "published", "done"}
    /\ siGrant \in {"none"} \cup Grants
    /\ siSrv \in ServerGens
    /\ siHadServer \in BOOLEAN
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
    /\ siPhase = "idle"
    /\ siGrant = "none"
    /\ siSrv = 0
    /\ siHadServer = FALSE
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

\* --- OAuth Sign-in inside `inLine` ---

SignInExchange(g) ==
    /\ siPhase = "idle"
    /\ accountLive
    /\ ~attemptAborted
    /\ lane = "none"
    /\ g \in Grants \ usedGrants
    /\ lane' = "signin"
    /\ siPhase' = "exchanged"
    /\ siGrant' = g
    /\ siDone' = FALSE
    /\ usedGrants' = usedGrants \cup {g}
    /\ slackGrants' = slackGrants \cup {g}
    /\ slackRefresh' = slackRefresh \cup {g}
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   grantExpired, renewalsThisExpiry, attemptAborted, siSrv, siHadServer,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInWhoAmIOk ==
    /\ siPhase = "exchanged"
    /\ ~attemptAborted
    /\ siPhase' = "whoami"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInWhoAmIAborted ==
    /\ siPhase = "exchanged"
    /\ attemptAborted
    /\ siPhase' = "published"
    /\ siDone' = FALSE
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siGrant, siSrv, siHadServer,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInPublishAbortedEarly ==
    /\ siPhase = "whoami"
    /\ (~accountLive \/ attemptAborted)
    /\ siPhase' = "published"
    /\ siDone' = FALSE
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siGrant, siSrv, siHadServer,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInMakeServer ==
    /\ siPhase = "whoami"
    /\ accountLive
    /\ ~attemptAborted
    /\ gonePending = {} /\ goneActive = 0
    /\ (liveServer = 0 => serverGen < MaxServerGen)
    /\ LET nextGen == IF liveServer = 0 THEN serverGen + 1 ELSE serverGen
           srv     == IF liveServer = 0 THEN nextGen ELSE liveServer
           had     == keptServer = srv
       IN /\ serverGen' = nextGen
          /\ liveServer' = srv
          /\ keptServer' = IF UsePublishServerCheck THEN srv ELSE keptServer
          /\ siSrv' = srv
          /\ siHadServer' = had
          /\ siPhase' = "made_server"
    /\ UNCHANGED <<accountLive, keptGrant, vault, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siGrant, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInPutVault ==
    /\ siPhase = "made_server"
    /\ vault' = vault \cup {siGrant}
    /\ siPhase' = "put_vault"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInCommitPublish ==
    /\ siPhase = "put_vault"
    /\ LET serverOk   == ~UsePublishServerCheck \/ (keptServer = siSrv /\ liveServer = siSrv)
           ok         == accountLive /\ ~attemptAborted /\ serverOk
           rolledSrv  == IF UsePublishServerCleanup /\ ~ok /\ ~siHadServer /\ keptServer = siSrv /\ keptGrant = "none"
                         THEN 0
                         ELSE keptServer
           nextServer == IF ok THEN siSrv ELSE rolledSrv
           nextGrant  == IF ok THEN siGrant ELSE keptGrant
       IN /\ keptServer' = nextServer
          /\ keptGrant' = nextGrant
          /\ siDone' = ok
          /\ liveServer' = IF UsePublishServerCleanup /\ ~ok /\ ~siHadServer /\ liveServer = siSrv
                           THEN 0
                           ELSE liveServer
          /\ vault' = IF accountLive /\ (ok \/ UsePublishVaultCleanup) THEN KeepOnlyVault(nextGrant) ELSE vault
          /\ grantExpired' = IF ok THEN FALSE ELSE grantExpired
          /\ renewalsThisExpiry' = IF ok THEN 0 ELSE renewalsThisExpiry
          /\ siPhase' = "published"
    /\ UNCHANGED <<accountLive, serverGen, gonePending, goneActive, goneHeld, slackGrants, slackRefresh, usedGrants,
                   lane, attemptAborted, siGrant, siSrv, siHadServer,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

SignInFinish ==
    /\ siPhase = "published"
    /\ slackGrants' = IF UseAbortRevoke /\ ~siDone THEN slackGrants \ {siGrant} ELSE slackGrants
    /\ lane' = ReleaseLane("signin")
    /\ siPhase' = "done"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   attemptAborted, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* --- Cancel sign-in ---

CancelStart ==
    /\ cancelPhase = "idle"
    /\ siPhase \in {"exchanged", "whoami", "made_server", "put_vault"}
    /\ attemptAborted' = TRUE
    /\ cancelPhase' = IF UseCancelDrain THEN "draining" ELSE "returned"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, siPhase, siGrant, siSrv, siHadServer, siDone,
                   removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

CancelDrain ==
    /\ cancelPhase = "draining"
    /\ lane = "none"
    /\ cancelPhase' = "returned"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
                   removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* --- Sign-out ---

SignOut ==
    /\ accountLive
    /\ keptGrant /= "none"
    /\ lane = "none"
    /\ attemptAborted' = TRUE
    /\ slackGrants' = slackGrants \ {keptGrant}
    /\ keptGrant' = "none"
    /\ vault' = {}
    /\ grantExpired' = FALSE
    /\ renewalsThisExpiry' = 0
    /\ UNCHANGED <<accountLive, keptServer, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackRefresh, usedGrants, lane, siPhase, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* --- External MCP server deletion + non-lane `serverGone` (split at `await heldBy`) ---

DeleteMcpServer ==
    /\ liveServer > 0
    /\ gonePending' = gonePending \cup {liveServer}
    /\ liveServer' = 0
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, serverGen, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

ServerGoneReadHeld(g) ==
    /\ g \in gonePending
    /\ goneActive = 0
    /\ gonePending' = gonePending \ {g}
    /\ IF accountLive /\ keptServer = g
       THEN /\ attemptAborted' = TRUE
            /\ goneActive' = g
            /\ goneHeld' = keptGrant
       ELSE UNCHANGED <<attemptAborted, goneActive, goneHeld>>
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, siPhase, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* When `UseServerGoneGrantGuard`, if `grant` rotated while `heldBy` read the vault, re-queue to re-read `heldBy`
\* rather than clearing the new grant while revoking the stale one.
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
                   lane, attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rPhase, rOldGrant, rNewGrant, doubleRefreshFail>>

\* --- Account deletion ---

RemoveStart ==
    /\ removePhase = "idle"
    /\ accountLive
    /\ attemptAborted' = IF UseRemoveDrain THEN TRUE ELSE attemptAborted
    /\ removePhase' = "draining"
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, siPhase, siGrant, siSrv, siHadServer, siDone,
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
    /\ removePhase' = "done"
    /\ UNCHANGED <<serverGen, gonePending, goneActive, goneHeld, slackRefresh, usedGrants,
                   lane, attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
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
                   lane, attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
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
                   attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rNewGrant, doubleRefreshFail>>

RefreshAlreadyDone(r) ==
    /\ rPhase[r] = "locked"
    /\ (~accountLive \/ keptGrant = "none" \/ ~grantExpired)
    /\ lane' = ReleaseLane(r)
    /\ rPhase' = [rPhase EXCEPT ![r] = "done"]
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, vault, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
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
                   grantExpired, attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rOldGrant>>

RefreshPutVault(r) ==
    /\ rPhase[r] = "refreshed"
    /\ vault' = vault \cup {rNewGrant[r]}
    /\ rPhase' = [rPhase EXCEPT ![r] = "put"]
    /\ UNCHANGED <<accountLive, keptServer, keptGrant, liveServer, serverGen, gonePending, goneActive, goneHeld,
                   slackGrants, slackRefresh, usedGrants, grantExpired, renewalsThisExpiry,
                   lane, attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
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
                   slackRefresh, usedGrants, renewalsThisExpiry, attemptAborted, siPhase, siGrant, siSrv, siHadServer, siDone,
                   cancelPhase, removePhase, rOldGrant, rNewGrant, doubleRefreshFail>>

AllIdle ==
    /\ siPhase \in {"idle", "done"}
    /\ cancelPhase \in {"idle", "returned"}
    /\ removePhase \in {"idle", "done"}
    /\ \A r \in RefreshCallers : rPhase[r] \in {"idle", "done"}
    /\ gonePending = {} /\ goneActive = 0
    /\ UNCHANGED vars

Next ==
    \/ AllIdle
    \/ \E g \in Grants : SignInExchange(g)
    \/ SignInWhoAmIOk
    \/ SignInWhoAmIAborted
    \/ SignInPublishAbortedEarly
    \/ SignInMakeServer
    \/ SignInPutVault
    \/ SignInCommitPublish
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
    /\ siPhase \in {"idle", "done"}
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

\* Signed out (at quiescence): no grant in vault and no live grant left at Slack.
SignedOutClean ==
    (Quiescent /\ accountLive /\ keptGrant = "none") =>
        /\ vault = {}
        /\ slackGrants = {}

\* Deleted (at quiescence): no grant in vault, no live grant at Slack, and no MCP server remain.
DeletedClean ==
    (Quiescent /\ ~accountLive) =>
        /\ keptGrant = "none"
        /\ keptServer = 0
        /\ vault = {}
        /\ slackGrants = {}
        /\ liveServer = 0

\* Once `cancelSignIn` returns, the cancelled sign-in has already settled: no live Slack grant, and a cancelled first
\* sign-in leaves no uncommitted MCP server.
CancelReturnedClean ==
    (cancelPhase = "returned" /\ keptGrant = "none") =>
        /\ siPhase = "done"
        /\ slackGrants = {}
        /\ (~siHadServer => liveServer = 0 /\ keptServer = 0)

\* At most one renewal per expiry, and single-use refresh tokens are never double-spent concurrently.
OneRenewalPerExpiry ==
    /\ renewalsThisExpiry <= 1
    /\ ~doubleRefreshFail

====
