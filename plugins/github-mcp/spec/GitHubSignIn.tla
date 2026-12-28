---- MODULE GitHubSignIn ----
\* Faithful TLA+ model of `plugins/github-mcp/sign-ins.ts`:
\* - Per-account Web Lock `inTurn` serializes `signIn`, `signOut`, `remove`, and startup `settle`.
\* - `serverGone` does NOT acquire `inTurn`; instead Pi Roam's keyed `makeThing` and `remove` wait for any pending
\*   or in-flight `gone` hook of the deleted server (`gonePending = {} /\ goneActive = 0`), preventing `serverGone`
\*   from wiping a newer sign-in's token.
\* - `signIn` names its server before `secrets.put`, runs `checkServer` before and after writing, and cleans up in
\*   `finally` under `BACKGROUND_CONTEXT` even if the caller aborts.
\* - `signOut` runs `dropOthers` under `BACKGROUND_CONTEXT` so caller abort after clearing `signedIn` still drops the token.
\* - `remove` deletes the MCP server by its deterministic key (`thingIdFor(serverKeyOf)`), even if a crashed/failed first
\*   sign-in created the server without recording `keptServer`.
\* - A crash at any point drops in-memory locks/hooks; startup `settle` repairs orphaned vault tokens and servers
\*   deleted while the plugin was off.

EXTENDS Naturals, FiniteSets

CONSTANTS
    Callers,              \* Concurrent callers (e.g. {"c1", "c2"})
    Tokens,               \* Distinct vault token names minted by secrets.put (e.g. {"t1", "t2"})
    MaxServerGen,         \* Max MCP server generations (e.g. 2)
    MaxCrashes,           \* Max crash/restart cycles (e.g. 1)
    UseTurnLock,          \* TRUE in real spec; FALSE in MutantNoTurnLock (races.e2e.test.ts G1, G5)
    UsePostWriteCheck,    \* TRUE in real spec; FALSE in MutantNoPostWriteCheck (races.e2e.test.ts G2a, G2b)
    UseDropOthers,        \* TRUE in real spec; FALSE in MutantNoDropOthers (races.e2e.test.ts G4)
    UseBackgroundSignOut, \* TRUE in real spec; FALSE in MutantCallerCtxSignOut (races.e2e.test.ts G3)
    UseStartupSettle,     \* TRUE in real spec; FALSE in MutantNoStartupSettle (races.e2e.test.ts G6, G7)
    UseKeyedRemove        \* TRUE in real spec; FALSE in MutantNoKeyedRemove (races.e2e.test.ts G10)

ServerGens == 0..MaxServerGen

VARIABLES
    accountLive,  \* BOOLEAN: account exists in `accounts` document
    keptServer,   \* 0..MaxServerGen (0 = null)
    keptSecret,   \* {"none"} \cup Tokens ("none" = signedIn: null)
    vault,        \* SUBSET Tokens: tokens currently stored in Pi's vault for this account
    liveServer,   \* 0..MaxServerGen (0 = no live MCP server in Pi)
    serverGen,    \* 0..MaxServerGen: highest MCP server generation ever created
    gonePending,  \* SUBSET (1..MaxServerGen): deleted servers whose async `serverGone` has not started
    goneActive,   \* 0..MaxServerGen: server whose `serverGone` is between `tx` and `keepOnly`
    lockHolder,   \* {"none", "remove", "settle"} \cup Callers
    cPhase,       \* [Callers -> phase]
    cTok,         \* [Callers -> {"none"} \cup Tokens]
    cSrv,         \* [Callers -> 0..MaxServerGen]
    usedTokens,   \* SUBSET Tokens: vault token names already allocated
    removePhase,  \* {"idle", "locked", "done"}
    settlePhase,  \* {"idle", "needed", "locked", "done"}
    crashes,      \* 0..MaxCrashes
    falseSuccess  \* TRUE if signIn ever returned success after its server was already deleted

vars == <<accountLive, keptServer, keptSecret, vault, liveServer, serverGen, gonePending, goneActive,
          lockHolder, cPhase, cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

CallerPhases == {
    "idle", "checked", "made", "stored", "dropped", "aborted_vault", "so_cleared", "done"
}

TypeOK ==
    /\ accountLive \in BOOLEAN
    /\ keptServer \in ServerGens
    /\ keptSecret \in {"none"} \cup Tokens
    /\ vault \in SUBSET Tokens
    /\ liveServer \in ServerGens
    /\ serverGen \in ServerGens
    /\ gonePending \in SUBSET (1..MaxServerGen)
    /\ goneActive \in ServerGens
    /\ lockHolder \in {"none", "remove", "settle"} \cup Callers
    /\ cPhase \in [Callers -> CallerPhases]
    /\ cTok \in [Callers -> {"none"} \cup Tokens]
    /\ cSrv \in [Callers -> ServerGens]
    /\ usedTokens \in SUBSET Tokens
    /\ removePhase \in {"idle", "locked", "done"}
    /\ settlePhase \in {"idle", "needed", "locked", "done"}
    /\ crashes \in 0..MaxCrashes
    /\ falseSuccess \in BOOLEAN

Init ==
    /\ accountLive = TRUE
    /\ keptServer = 0
    /\ keptSecret = "none"
    /\ vault = {}
    /\ liveServer = 0
    /\ serverGen = 0
    /\ gonePending = {}
    /\ goneActive = 0
    /\ lockHolder = "none"
    /\ cPhase = [c \in Callers |-> "idle"]
    /\ cTok = [c \in Callers |-> "none"]
    /\ cSrv = [c \in Callers |-> 0]
    /\ usedTokens = {}
    /\ removePhase = "idle"
    /\ settlePhase = "idle"
    /\ crashes = 0
    /\ falseSuccess = FALSE

ReleaseLock(holder) ==
    IF lockHolder = holder THEN "none" ELSE lockHolder

DropOthersVault(secret) ==
    IF secret = "none" THEN {} ELSE vault \cap {secret}

\* --- Sign-in ---

\* Step 1: validate token at GitHub outside `inTurn`.
SignInValidate(c, tok) ==
    /\ cPhase[c] = "idle"
    /\ tok \in Tokens \ usedTokens
    /\ cPhase' = [cPhase EXCEPT ![c] = "checked"]
    /\ cTok' = [cTok EXCEPT ![c] = tok]
    /\ usedTokens' = usedTokens \cup {tok}
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, vault, liveServer, serverGen, gonePending, goneActive,
                   lockHolder, cSrv, removePhase, settlePhase, crashes, falseSuccess>>

\* Step 2a: acquire `inTurn`, account was already deleted -> reject cleanly.
SignInAccountGone(c) ==
    /\ cPhase[c] = "checked"
    /\ (UseTurnLock => lockHolder = "none")
    /\ ~accountLive
    /\ cPhase' = [cPhase EXCEPT ![c] = "done"]
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, vault, liveServer, serverGen, gonePending, goneActive,
                   lockHolder, cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

\* Step 2b: acquire `inTurn`, makeThing(McpServerKind) (waits for deleted server's `gone` hook to finish), record `keptServer`.
SignInMakeServer(c) ==
    /\ cPhase[c] = "checked"
    /\ accountLive
    /\ gonePending = {} /\ goneActive = 0
    /\ (UseTurnLock => lockHolder = "none")
    /\ (liveServer = 0 => serverGen < MaxServerGen)
    /\ LET nextGen == IF liveServer = 0 THEN serverGen + 1 ELSE serverGen
           srv     == IF liveServer = 0 THEN nextGen ELSE liveServer
       IN /\ serverGen' = nextGen
          /\ liveServer' = srv
          /\ keptServer' = srv
          /\ cSrv' = [cSrv EXCEPT ![c] = srv]
          /\ lockHolder' = IF UseTurnLock THEN c ELSE lockHolder
          /\ cPhase' = [cPhase EXCEPT ![c] = "made"]
    /\ UNCHANGED <<accountLive, keptSecret, vault, gonePending, goneActive, cTok, usedTokens,
                   removePhase, settlePhase, crashes, falseSuccess>>

\* Step 2c: makeThing succeeds on first sign-in, then `change({ server })` fails (leaving server created without keptServer).
SignInMakeServerFailRecord(c) ==
    /\ cPhase[c] = "checked"
    /\ accountLive
    /\ liveServer = 0
    /\ keptServer = 0
    /\ gonePending = {} /\ goneActive = 0
    /\ (UseTurnLock => lockHolder = "none")
    /\ serverGen < MaxServerGen
    /\ serverGen' = serverGen + 1
    /\ liveServer' = serverGen + 1
    /\ cPhase' = [cPhase EXCEPT ![c] = "done"]
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, vault, gonePending, goneActive,
                   lockHolder, cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

\* Step 3a: pre-vault `checkServer` detects server was deleted -> `forgetServer` and fail.
SignInPreCheckFails(c) ==
    /\ cPhase[c] = "made"
    /\ ~(keptServer = cSrv[c] /\ liveServer = cSrv[c])
    /\ keptServer' = IF keptServer = cSrv[c] THEN 0 ELSE keptServer
    /\ keptSecret' = IF keptServer = cSrv[c] THEN "none" ELSE keptSecret
    /\ vault' = {}
    /\ lockHolder' = ReleaseLock(c)
    /\ cPhase' = [cPhase EXCEPT ![c] = "done"]
    /\ UNCHANGED <<accountLive, liveServer, serverGen, gonePending, goneActive, cTok, cSrv, usedTokens,
                   removePhase, settlePhase, crashes, falseSuccess>>

\* Step 3b: pre-vault `checkServer` passes -> `secrets.put(tok)` writes token into vault.
SignInPutVault(c) ==
    /\ cPhase[c] = "made"
    /\ keptServer = cSrv[c] /\ liveServer = cSrv[c]
    /\ vault' = vault \cup {cTok[c]}
    /\ cPhase' = [cPhase EXCEPT ![c] = "stored"]
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, liveServer, serverGen, gonePending, goneActive,
                   lockHolder, cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

\* Step 4a: caller aborts while `secrets.put` already stored token -> enters `finally` without committing `keptSecret`.
SignInCallerAbortsAtVault(c) ==
    /\ cPhase[c] = "stored"
    /\ cPhase' = [cPhase EXCEPT ![c] = "aborted_vault"]
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, vault, liveServer, serverGen, gonePending, goneActive,
                   lockHolder, cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

SignInAbortCleanup(c) ==
    /\ cPhase[c] = "aborted_vault"
    /\ vault' = IF UseDropOthers THEN DropOthersVault(keptSecret) ELSE vault
    /\ lockHolder' = ReleaseLock(c)
    /\ cPhase' = [cPhase EXCEPT ![c] = "done"]
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, liveServer, serverGen, gonePending, goneActive,
                   cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

\* Step 4b: `self.tx` commits `keptSecret` if `keptServer = cSrv[c]`, then `finally { dropOthers }`.
SignInCommitAndDrop(c) ==
    /\ cPhase[c] = "stored"
    /\ LET nextSecret == IF accountLive /\ keptServer = cSrv[c] THEN cTok[c] ELSE keptSecret
       IN /\ keptSecret' = nextSecret
          /\ vault' = IF UseDropOthers THEN DropOthersVault(nextSecret) ELSE vault
          /\ cPhase' = [cPhase EXCEPT ![c] = "dropped"]
    /\ UNCHANGED <<accountLive, keptServer, liveServer, serverGen, gonePending, goneActive,
                   lockHolder, cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

\* Step 5: post-write `checkServer()` runs before releasing `inTurn`.
SignInPostCheck(c) ==
    /\ cPhase[c] = "dropped"
    /\ LET serverMissing == ~(keptServer = cSrv[c] /\ liveServer = cSrv[c])
       IN IF UsePostWriteCheck /\ serverMissing
          THEN /\ keptServer' = IF keptServer = cSrv[c] THEN 0 ELSE keptServer
               /\ keptSecret' = IF keptServer = cSrv[c] THEN "none" ELSE keptSecret
               /\ vault' = {}
               /\ UNCHANGED falseSuccess
          ELSE /\ UNCHANGED <<keptServer, keptSecret, vault>>
               /\ falseSuccess' = (falseSuccess \/ serverMissing)
    /\ lockHolder' = ReleaseLock(c)
    /\ cPhase' = [cPhase EXCEPT ![c] = "done"]
    /\ UNCHANGED <<accountLive, liveServer, serverGen, gonePending, goneActive, cTok, cSrv, usedTokens,
                   removePhase, settlePhase, crashes>>

\* --- Sign-out ---

SignOutClear(c) ==
    /\ cPhase[c] = "idle"
    /\ accountLive
    /\ (UseTurnLock => lockHolder = "none")
    /\ keptSecret' = "none"
    /\ lockHolder' = IF UseTurnLock THEN c ELSE lockHolder
    /\ cPhase' = [cPhase EXCEPT ![c] = "so_cleared"]
    /\ UNCHANGED <<accountLive, keptServer, vault, liveServer, serverGen, gonePending, goneActive,
                   cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

SignOutDrop(c, callerAborted) ==
    /\ cPhase[c] = "so_cleared"
    /\ vault' = IF UseDropOthers /\ (~callerAborted \/ UseBackgroundSignOut)
                THEN DropOthersVault(keptSecret)
                ELSE vault
    /\ lockHolder' = ReleaseLock(c)
    /\ cPhase' = [cPhase EXCEPT ![c] = "done"]
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, liveServer, serverGen, gonePending, goneActive,
                   cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

\* --- External MCP server deletion + non-turn `serverGone` ---

DeleteMcpServer ==
    /\ liveServer > 0
    /\ gonePending' = gonePending \cup {liveServer}
    /\ liveServer' = 0
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, vault, serverGen, goneActive,
                   lockHolder, cPhase, cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

\* `serverGone` does NOT acquire `inTurn`: clears `keptServer`/`keptSecret` matching `g`, then drops vault tokens.
ServerGoneClear(g) ==
    /\ g \in gonePending
    /\ goneActive = 0
    /\ gonePending' = gonePending \ {g}
    /\ goneActive' = g
    /\ keptServer' = IF keptServer = g THEN 0 ELSE keptServer
    /\ keptSecret' = IF keptServer = g THEN "none" ELSE keptSecret
    /\ UNCHANGED <<accountLive, vault, liveServer, serverGen, lockHolder, cPhase, cTok, cSrv, usedTokens,
                   removePhase, settlePhase, crashes, falseSuccess>>

ServerGoneDropVault ==
    /\ goneActive > 0
    /\ vault' = {}
    /\ goneActive' = 0
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, liveServer, serverGen, gonePending,
                   lockHolder, cPhase, cTok, cSrv, usedTokens, removePhase, settlePhase, crashes, falseSuccess>>

\* --- Account deletion ---

RemoveAcquire ==
    /\ removePhase = "idle"
    /\ accountLive
    /\ gonePending = {} /\ goneActive = 0
    /\ (UseTurnLock => lockHolder = "none")
    /\ lockHolder' = IF UseTurnLock THEN "remove" ELSE lockHolder
    /\ removePhase' = "locked"
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, vault, liveServer, serverGen, gonePending, goneActive,
                   cPhase, cTok, cSrv, usedTokens, settlePhase, crashes, falseSuccess>>

RemoveFinish ==
    /\ removePhase = "locked"
    /\ liveServer' = IF UseKeyedRemove \/ (keptServer > 0 /\ keptServer = liveServer) THEN 0 ELSE liveServer
    /\ accountLive' = FALSE
    /\ keptServer' = 0
    /\ keptSecret' = "none"
    /\ vault' = {}
    /\ gonePending' = {}
    /\ lockHolder' = ReleaseLock("remove")
    /\ removePhase' = "done"
    /\ UNCHANGED <<serverGen, goneActive, cPhase, cTok, cSrv, usedTokens, settlePhase, crashes, falseSuccess>>

\* --- Crash & startup `settle` ---

Crash ==
    /\ crashes < MaxCrashes
    /\ accountLive
    \* Only crash when something interesting is in flight or a server was deleted while running.
    /\ \/ \E c \in Callers : cPhase[c] \in {"made", "stored", "dropped", "so_cleared"}
       \/ gonePending /= {}
       \/ goneActive /= 0
    /\ crashes' = crashes + 1
    /\ lockHolder' = "none"
    /\ goneActive' = 0
    /\ gonePending' = {}
    /\ cPhase' = [c \in Callers |-> IF cPhase[c] = "idle" THEN "idle" ELSE "done"]
    /\ removePhase' = IF removePhase = "locked" THEN "idle" ELSE removePhase
    /\ settlePhase' = IF UseStartupSettle THEN "needed" ELSE "done"
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, vault, liveServer, serverGen, cTok, cSrv, usedTokens, falseSuccess>>

SettleAcquire ==
    /\ settlePhase = "needed"
    /\ (UseTurnLock => lockHolder = "none")
    /\ lockHolder' = IF UseTurnLock THEN "settle" ELSE lockHolder
    /\ settlePhase' = "locked"
    /\ UNCHANGED <<accountLive, keptServer, keptSecret, vault, liveServer, serverGen, gonePending, goneActive,
                   cPhase, cTok, cSrv, usedTokens, removePhase, crashes, falseSuccess>>

SettleFinish ==
    /\ settlePhase = "locked"
    /\ IF ~accountLive
       THEN UNCHANGED <<keptServer, keptSecret, vault>>
       ELSE IF keptServer /= 0 /\ liveServer /= keptServer
            THEN /\ keptServer' = 0
                 /\ keptSecret' = "none"
                 /\ vault' = {}
            ELSE /\ keptServer' = keptServer
                 /\ keptSecret' = keptSecret
                 /\ vault' = DropOthersVault(keptSecret)
    /\ lockHolder' = ReleaseLock("settle")
    /\ settlePhase' = "done"
    /\ UNCHANGED <<accountLive, liveServer, serverGen, gonePending, goneActive, cPhase, cTok, cSrv, usedTokens,
                   removePhase, crashes, falseSuccess>>

\* Terminal stuttering step once nothing can make progress, so TLC still flags any unexpected deadlock.
AllIdle ==
    /\ \A c \in Callers : cPhase[c] = "done" \/ (~accountLive /\ cPhase[c] = "idle")
    /\ removePhase \in {"idle", "done"}
    /\ settlePhase \in {"idle", "done"}
    /\ gonePending = {}
    /\ goneActive = 0
    /\ UNCHANGED vars

Next ==
    \/ AllIdle
    \/ \E c \in Callers :
        \/ \E tok \in Tokens : SignInValidate(c, tok)
        \/ SignInAccountGone(c)
        \/ SignInMakeServer(c)
        \/ SignInMakeServerFailRecord(c)
        \/ SignInPreCheckFails(c)
        \/ SignInPutVault(c)
        \/ SignInCallerAbortsAtVault(c)
        \/ SignInAbortCleanup(c)
        \/ SignInCommitAndDrop(c)
        \/ SignInPostCheck(c)
        \/ SignOutClear(c)
        \/ \E aborted \in BOOLEAN : SignOutDrop(c, aborted)
    \/ DeleteMcpServer
    \/ \E g \in 1..MaxServerGen : ServerGoneClear(g)
    \/ ServerGoneDropVault
    \/ RemoveAcquire
    \/ RemoveFinish
    \/ Crash
    \/ SettleAcquire
    \/ SettleFinish

Spec == Init /\ [][Next]_vars

\* --- Invariants ---

Quiescent ==
    /\ \A c \in Callers : cPhase[c] \in {"idle", "done"}
    /\ removePhase \in {"idle", "done"}
    /\ settlePhase \in {"idle", "done"}
    /\ gonePending = {}
    /\ goneActive = 0

\* Signed in (at quiescence): vault holds exactly the named token, and its MCP server exists.
SignedInConsistent ==
    (Quiescent /\ accountLive /\ keptSecret /= "none") =>
        /\ keptServer /= 0
        /\ liveServer = keptServer
        /\ vault = {keptSecret}

\* Signed out (at quiescence): no token remains in the vault.
SignedOutClean ==
    (Quiescent /\ accountLive /\ keptSecret = "none") =>
        vault = {}

\* Deleted (at quiescence): no token and no MCP server remain.
DeletedClean ==
    (Quiescent /\ ~accountLive) =>
        /\ keptSecret = "none"
        /\ keptServer = 0
        /\ vault = {}
        /\ liveServer = 0

\* Sign-in never returns success if its MCP server was already deleted before the turn ended.
NoFalseSignInSuccess == ~falseSuccess

====
