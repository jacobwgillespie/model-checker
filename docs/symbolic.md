## Symbolic / Inductive Model Checking Notes (for BUG 2 and beyond)

This project’s current checker is an **explicit-state** model checker: it enumerates reachable states (bounded by `maxStates`) and then runs an LTL emptiness check (Büchi/product + SCC) to find counterexamples.

That approach is great for finding bugs (counterexamples), but it generally **cannot prove satisfaction** of safety properties like `□P` when:

- the reachable state space is infinite, or
- the reachable state space is finite but exceeds exploration bounds.

To prove `□P` (or other properties) without full enumeration, we need methods that reason about **sets of states symbolically** (and usually need a symbolic transition relation).

### 1) Inductive invariants / k-induction

**Goal**: Prove `□P` by induction instead of enumeration.

- **1-induction**:
  - Base: \(I(s) \Rightarrow P(s)\)
  - Step: \(P(s) \wedge T(s,s') \Rightarrow P(s')\)
- **k-induction**:
  - Base: show \(P\) holds for the first \(k\) steps from \(I\)
  - Step: assume \(P\) holds for \(k\) consecutive steps, prove it holds at step \(k+1\)

**Pros**

- Simple conceptually; often effective for “counter-like” systems.
- Can often prove many invariants quickly with a solver.

**Cons**

- Not complete (may return “unknown” even if true).
- Needs a symbolic encoding of \(I\) and \(T\) (or a restricted DSL that can produce them).

**What it would require here**

- A new modeling path where the user provides (or we can derive) constraints for `Init` and `Next` as formulas suitable for SAT/SMT.

### 2) IC3 / PDR (Property-Directed Reachability)

**Goal**: Either find a counterexample to `□P` or automatically synthesize an inductive invariant that implies `P`.

**How it works (high level)**

- Maintains a sequence of over-approximations (“frames”) of reachable states.
- Uses SAT/SMT queries to block bad states and generalize blocking clauses.
- If it converges, it produces an inductive invariant; if it fails, it produces a counterexample trace.

**Pros**

- Often succeeds where k-induction fails.
- Produces usable inductive invariants.

**Cons**

- Significant implementation complexity.
- Again requires symbolic \(I\) and \(T\).

**What it would require here**

- Same as k-induction: a symbolic transition system interface (or DSL).
- Solver integration and careful engineering for correctness/performance.

### 3) Abstract interpretation (forward over-approximation)

**Goal**: Compute an over-approximation of reachable states in an abstract domain; if the abstract reachable set implies `P`, we’ve proved `□P`.

**Examples of abstract domains**

- Intervals (`x ∈ [0, ∞)`), congruences (`x mod 2`), octagons, polyhedra, etc.

**Pros**

- Very effective for numeric/state-machine invariants (like monotone counters).
- Fully automatic if the model is in a supported fragment.

**Cons**

- Conservative (can return “unknown”).
- Needs a way to interpret transitions abstractly (hard with arbitrary TS code).

**What it would require here**

- A restricted transition representation (or a parallel “symbolic” API).
- Widening/narrowing to ensure convergence on loops.

### 4) Predicate abstraction + CEGAR

**Goal**: Build a finite abstraction using a set of predicates, model check it, and refine predicates if the counterexample is spurious.

**Pipeline**

- Choose predicates \(p_1,\dots,p_n\)
- Build an abstract transition system over predicate valuations
- Model check property on abstraction
- If counterexample is spurious, refine by adding predicates (CEGAR loop)

**Pros**

- Can handle richer boolean structure than simple numeric domains.
- Can be paired with both safety and some liveness workflows.

**Cons**

- Substantial complexity; needs solver for abstraction/refinement.
- Requires a symbolic encoding (or a DSL) to answer abstraction queries.

### 5) Symbolic model checking with BDDs / SAT-based fixpoints

**BDD-based** (classic):

- Encode state variables as booleans/bitvectors, represent sets of states with BDDs, compute reachability fixpoints.

**SAT/SMT-based**:

- Often used as BMC + induction/PDR, or as SAT-based reachability/fixpoint techniques in restricted settings.

**Pros**

- Extremely powerful when the model is naturally boolean/bitvector and fits the encoding.

**Cons**

- Arbitrary JS transitions don’t map directly.
- Engineering effort and solver dependencies.

### 6) Bounded Model Checking (BMC) vs proof of safety

**BMC** checks for counterexamples up to some depth \(k\). It is great for finding bugs, but:

- If it finds no bug up to \(k\), it does **not** prove `□P` in general.
- Proof requires induction/PDR/abstraction, or full state enumeration.

This is why BUG 1 (pure `next` nesting) could be fixed with a finite-horizon check, but BUG 2 (`always`) cannot be generally “proved satisfied” under bounded exploration.

### Fairness / liveness notes (relevance to this repo)

- Fairness is an **ω-property** (about infinite executions). Many fairness assumptions can’t be decided from a bounded prefix alone.
- In this repo:
  - Some fairness is represented as **justice constraints over SCCs** (weak fairness), and
  - Some is represented as **LTL assumptions** (strong fairness encoded as `assumption -> property`).

When combining “bounded” evaluation with fairness, you generally need an additional check: “does this prefix have a fair infinite extension?” (often reducible to reachability of a fair SCC).

### Practical integration options for this codebase

Because `Model.next` is arbitrary TypeScript code, a full symbolic engine needs a different representation:

1. **New API**: `SymbolicModel` where users provide `Init` and `Next` as constraints (SMT/SAT), plus variable declarations.
2. **Restricted DSL**: a transition DSL that can be executed concretely and also compiled to constraints/abstract transfer functions.
3. **Hybrid**: keep explicit exploration but allow users to supply inductive invariants/lemmas that can be checked symbolically against a transition relation (requires the relation).

### “Small” vs “real” fixes

- “Small” ergonomic fix: recognize syntactic tautologies (`tt()`) and maybe detect trivial constant predicates.
- “Real” safety proof: add induction/PDR/abstraction backends (requires symbolic modeling).
