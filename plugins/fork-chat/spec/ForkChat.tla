---- MODULE ForkChat ----
EXTENDS Integers, Sequences, FiniteSets

\* Models concurrent ForkService calls against one parent workspace:
\* - Per-parent lock serializes sibling-name scan + session creation (`NoDuplicateForkName`).
\* - Seed failures clean up the newly created session (`NoOrphanSession`).
\* `UseLock` and `UseCleanup` are TRUE in ForkChat.cfg. The two mutant configs turn one off each; scripts/check expects
\* TLC to refute them, so an invariant that stops catching anything fails the check.

CONSTANTS Workers, MaxIter, UseLock, UseCleanup

VARIABLES
    lockHolder,   \* "none" or w \in Workers
    phase,        \* [w \in Workers |-> "idle" | "validated" | "locked" | "created" | "seeded" | "failed" | "done"]
    chosenNum,    \* [w \in Workers |-> 0..MaxIter]
    sessions      \* set of live forked session records [id |-> w, num |-> n, complete |-> BOOLEAN]

vars == <<lockHolder, phase, chosenNum, sessions>>

TypeOK ==
    /\ lockHolder \in {"none"} \cup Workers
    /\ phase \in [Workers -> {"idle", "validated", "locked", "created", "seeded", "failed", "done"}]
    /\ chosenNum \in [Workers -> 0..MaxIter]

Init ==
    /\ lockHolder = "none"
    /\ phase = [w \in Workers |-> "idle"]
    /\ chosenNum = [w \in Workers |-> 0]
    /\ sessions = {}

SmallestFree(used) ==
    CHOOSE n \in 1..MaxIter :
        n \notin used /\ \A k \in 1..(n - 1) : k \in used

ValidateCutoff(w) ==
    /\ phase[w] = "idle"
    /\ phase' = [phase EXCEPT ![w] = "validated"]
    /\ UNCHANGED <<lockHolder, chosenNum, sessions>>

AcquireLockAndPick(w) ==
    /\ phase[w] = "validated"
    /\ (UseLock => lockHolder = "none")
    /\ LET used == {s.num : s \in sessions}
       IN /\ chosenNum' = [chosenNum EXCEPT ![w] = SmallestFree(used)]
          /\ lockHolder' = w
          /\ phase' = [phase EXCEPT ![w] = "locked"]
          /\ UNCHANGED sessions

CreateSessionAndUnlock(w) ==
    /\ phase[w] = "locked"
    /\ (UseLock => lockHolder = w)
    /\ sessions' = sessions \cup {[id |-> w, num |-> chosenNum[w], complete |-> FALSE]}
    /\ lockHolder' = "none"
    /\ phase' = [phase EXCEPT ![w] = "created"]
    /\ UNCHANGED chosenNum

SeedSucceeds(w) ==
    /\ phase[w] = "created"
    /\ sessions' = {IF s.id = w THEN [s EXCEPT !.complete = TRUE] ELSE s : s \in sessions}
    /\ phase' = [phase EXCEPT ![w] = "done"]
    /\ UNCHANGED <<lockHolder, chosenNum>>

SeedFails(w) ==
    /\ phase[w] = "created"
    /\ phase' = [phase EXCEPT ![w] = "failed"]
    /\ UNCHANGED <<lockHolder, chosenNum, sessions>>

CleanupFailed(w) ==
    /\ phase[w] = "failed"
    /\ sessions' = IF UseCleanup THEN {s \in sessions : s.id /= w} ELSE sessions
    /\ phase' = [phase EXCEPT ![w] = "done"]
    /\ UNCHANGED <<lockHolder, chosenNum>>

\* Every fork ended: the one state with no next step. Said here so that TLC still reports any other as a deadlock.
AllDone ==
    /\ \A w \in Workers : phase[w] = "done"
    /\ UNCHANGED vars

Next ==
    \/ AllDone
    \/ \E w \in Workers :
        \/ ValidateCutoff(w)
        \/ AcquireLockAndPick(w)
        \/ CreateSessionAndUnlock(w)
        \/ SeedSucceeds(w)
        \/ SeedFails(w)
        \/ CleanupFailed(w)

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

\* Invariant 1: No two live forked sessions share the same iterator number.
NoDuplicateForkName ==
    \A s1, s2 \in sessions : s1.id /= s2.id => s1.num /= s2.num

\* Invariant 2: Once all workers finish, no incomplete orphan session remains.
NoOrphanSession ==
    (\A w \in Workers : phase[w] = "done") =>
        (\A s \in sessions : s.complete = TRUE)

====
