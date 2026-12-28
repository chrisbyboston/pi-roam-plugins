---- MODULE Sidequest ----
\* Formal model of Handoff Chat & Sidequest creation, clientRequestId idempotency,
\* failure cleanup, promotion, and parent archive/delete cascades.
\*
\* Three mutants verify that each invariant catches real regressions:
\*   - MutantNoIdempotency: disables clientRequestId deduplication
\*   - MutantNoCleanup: skips removing partial session/row when summarization fails
\*   - MutantCascadePromoted: cascades parent archive/delete through promoted nodes

EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS
    Root,
    Sessions,         \* Pool of candidate sidequest session IDs (e.g. {"sq1", "sq2"})
    Requests,         \* Pool of clientRequestIds (e.g. {"r1", "r2"})
    IdempotencyOn,    \* TRUE in real spec, FALSE in MutantNoIdempotency
    CleanupOn,        \* TRUE in real spec, FALSE in MutantNoCleanup
    RespectPromoted   \* TRUE in real spec, FALSE in MutantCascadePromoted

AllNodes == {Root} \cup Sessions

VARIABLES
    state,            \* [AllNodes -> {"none", "summarizing", "live", "archived", "deleted"}]
    parent,           \* [Sessions -> AllNodes \cup {"none"}]
    promoted,         \* [Sessions -> BOOLEAN]
    reqMap,           \* [Requests -> SUBSET Sessions]
    failed,           \* SUBSET Sessions
    lastDirect        \* AllNodes \cup {"none"} (the node directly targeted by the last Archive/Delete)

vars == <<state, parent, promoted, reqMap, failed, lastDirect>>

Init ==
    /\ state = [n \in AllNodes |-> IF n = Root THEN "live" ELSE "none"]
    /\ parent = [s \in Sessions |-> "none"]
    /\ promoted = [s \in Sessions |-> FALSE]
    /\ reqMap = [r \in Requests |-> {}]
    /\ failed = {}
    /\ lastDirect = "none"

\* Unpromoted descendants reachable from `p` (stopping at promoted nodes when RespectPromoted).
RECURSIVE Reach(_, _)
Reach(frontier, visited) ==
    LET next == { s \in Sessions :
                    /\ s \notin visited
                    /\ parent[s] \in frontier
                    /\ state[s] \in {"summarizing", "live"}
                    /\ (RespectPromoted => ~promoted[s]) }
    IN IF next = {}
       THEN visited
       ELSE Reach(next, visited \cup next)

UnpromotedDescendants(p) == Reach({p}, {})

\* Start a handoff request `r` from a live parent `p`, allocating fresh session `s`.
StartHandoff(r, p, s) ==
    /\ state[p] = "live"
    /\ state[s] = "none"
    /\ s \notin failed
    /\ (IdempotencyOn => reqMap[r] = {})
    /\ state' = [state EXCEPT ![s] = "summarizing"]
    /\ parent' = [parent EXCEPT ![s] = p]
    /\ reqMap' = [reqMap EXCEPT ![r] = @ \cup {s}]
    /\ lastDirect' = "none"
    /\ UNCHANGED <<promoted, failed>>

\* Summarization finishes cleanly: session becomes live.
FinishHandoff(s) ==
    /\ state[s] = "summarizing"
    /\ state' = [state EXCEPT ![s] = "live"]
    /\ lastDirect' = "none"
    /\ UNCHANGED <<parent, promoted, reqMap, failed>>

\* Summarization fails: CleanupOn removes session & request mapping; otherwise leaves orphan.
\* Once the summary is in (or someone wrote in it) a failure removes nothing: the retry is a FinishHandoff.
FailHandoff(r, s) ==
    /\ state[s] = "summarizing"
    /\ s \in reqMap[r]
    /\ failed' = failed \cup {s}
    /\ lastDirect' = "none"
    /\ IF CleanupOn
       THEN /\ state' = [state EXCEPT ![s] = "none"]
            /\ parent' = [parent EXCEPT ![s] = "none"]
            /\ reqMap' = [reqMap EXCEPT ![r] = @ \ {s}]
       ELSE UNCHANGED <<state, parent, reqMap>>
    /\ UNCHANGED promoted

\* Promote a live sidequest (keeps parent edge read-only).
Promote(s) ==
    /\ state[s] = "live"
    /\ ~promoted[s]
    /\ promoted' = [promoted EXCEPT ![s] = TRUE]
    /\ lastDirect' = "none"
    /\ UNCHANGED <<state, parent, reqMap, failed>>

\* Archive a live node and cascade to its unpromoted descendants.
Archive(p) ==
    /\ state[p] = "live"
    /\ LET targets == {p} \cup UnpromotedDescendants(p)
       IN state' = [n \in AllNodes |-> IF n \in targets THEN "archived" ELSE state[n]]
    /\ lastDirect' = p
    /\ UNCHANGED <<parent, promoted, reqMap, failed>>

\* Delete a live node and cascade to its unpromoted descendants.
Delete(p) ==
    /\ state[p] = "live"
    /\ LET targets == {p} \cup UnpromotedDescendants(p)
       IN state' = [n \in AllNodes |-> IF n \in targets THEN "deleted" ELSE state[n]]
    /\ lastDirect' = p
    /\ UNCHANGED <<parent, promoted, reqMap, failed>>

Next ==
    \/ \E r \in Requests, p \in AllNodes, s \in Sessions : StartHandoff(r, p, s)
    \/ \E s \in Sessions : FinishHandoff(s)
    \/ \E r \in Requests, s \in Sessions : FailHandoff(r, s)
    \/ \E s \in Sessions : Promote(s)
    \/ \E p \in AllNodes : Archive(p)
    \/ \E p \in AllNodes : Delete(p)

Spec == Init /\ [][Next]_vars

\* Invariant 1: No clientRequestId ever maps to more than one session.
NoDuplicateRequestSession ==
    \A r \in Requests : Cardinality(reqMap[r]) <= 1

\* Invariant 2: A failed handoff never leaves a live/summarizing orphan session.
NoOrphanPartialSession ==
    \A s \in failed : state[s] \notin {"summarizing", "live"}

\* Action property 3: A cascade triggered by archiving/deleting `lastDirect'` never
\* archives or deletes a different promoted session (nor changes any non-target promoted node).
CascadeRespectsPromotedAction ==
    [][lastDirect' /= "none" =>
        \A s \in Sessions :
            (s /= lastDirect' /\ promoted[s]) => state'[s] = state[s]]_vars

====
