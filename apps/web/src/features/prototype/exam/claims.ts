import type { QuestionTemplate } from "../data/bank";
import { quizzes } from "../data/quizzes";
import type { ExamQuestion, SubjectId } from "../types";

// The one-line quiz feedback is insufficient as an exam marking scheme.
// Curate separate, independently creditable arguments for the written version.
const reasoning: Record<string, [string, string]> = {
  aq7: [
    "The initial tree consists of one vertex.",
    "Each chosen edge joins a vertex already in the tree to a new vertex, preserving connectivity.",
  ],
  aq8: [
    "Breadth-first search minimises the number of edges.",
    "A one-hop route costing 9 is more expensive than two links costing 2 each.",
  ],
  aq9: [
    "Ascending insertion can produce a chain of right children.",
    "A search for the largest key then visits all $n$ nodes, giving linear cost.",
  ],
  lq7: [
    "The zero vector satisfies $A0=\\lambda 0$ for every scalar, so this equation alone cannot identify an eigenvalue.",
    "An eigenvector must be non-zero, even though the eigenspace contains zero.",
  ],
  lq10: [
    "Associativity gives $(AB)x=A(Bx)$.",
    "The intermediate column is $Bx$ and is therefore the input to $A$.",
  ],
  bq7: [
    "Ion channels allow passive movement down an electrochemical gradient.",
    "The gradient supplies the driving force, so the channel need not hydrolyse ATP.",
  ],
  bq10: [
    "Aquaporins provide additional pathways through the membrane.",
    "At the same non-zero water potential difference, more water can cross per unit time.",
  ],
  bq9: [
    "At sufficiently high substrate concentration the substrate outcompetes the inhibitor.",
    "The same limiting rate is approached, although a higher concentration is needed to reach half that rate.",
  ],
  mq7: [
    "On an elastic segment a small price rise causes a proportionally larger fall in quantity demanded.",
    "Since revenue is price times quantity, the loss of sales outweighs the higher receipt per unit.",
  ],
  mq9: [
    "Remittance determines who sends the money to the government, whereas relative price responses determine incidence.",
    "For example, with fixed quantity demanded and upward-sloping supply, the buyer price rises by the full tax.",
  ],
};
type FollowUp = [cue: string, challenge: string, solution: string];
const prompts: Record<string, FollowUp> = {
  aq7: [
    "Start with a single vertex. What must each new edge join?",
    "Contrast this with Kruskal’s first two choices on a four-vertex path with successive weights 1, 3 and 2.",
    "Kruskal selects the two disjoint end edges, so its forest need not yet be connected.",
  ],
  aq8: [
    "Compare a direct trip costing 9 with a two-hop trip costing 2 per hop.",
    "Give a condition on all the fares that would make this rule reliable.",
    "If all edges have the same positive cost, minimising hops also minimises total cost.",
  ],
  aq9: [
    "Consider a search for the last key after inserting keys in increasing order.",
    "Count the comparisons needed to build your worst-case tree from an empty tree.",
    "Insertion $i$ takes $i-1$ comparisons, giving $n(n-1)/2$ in all.",
  ],
  lq7: [
    "Check the equation at zero for two different values of $\\lambda$.",
    "Prove that a non-zero vector cannot correspond to two distinct eigenvalues of the same matrix.",
    "Subtracting the equations gives $(\\lambda-\\mu)v=0$, so non-zero $v$ forces equality.",
  ],
  lq10: [
    "Place brackets around the first matrix-vector product.",
    "For invertible matrices, write the inverse of $AB$ and verify the order.",
    "Multiplying $B^{-1}A^{-1}$ by $AB$ cancels $A$ first, then $B$, giving the identity.",
  ],
  bq7: [
    "Consider an open ion channel with an inward electrochemical gradient.",
    "Predict the result of reversing the driving force while keeping the channel open.",
    "Net flux reverses without any change in ATP consumption by the channel.",
  ],
  bq10: [
    "Compare two otherwise identical membranes at the same water potential difference.",
    "Would doubling channel density change the final volume of a cell in a fixed bath of impermeant solute?",
    "Only the rate changes. The final volume is set by equality of water potentials.",
  ],
  bq9: [
    "Consider the effect of very high substrate concentration at fixed inhibitor concentration.",
    "Sketch how the rate curve changes and identify the new half-rate concentration relative to the original.",
    "The curve lies below the original at finite positive concentrations and reaches half the common limit at higher substrate concentration.",
  ],
  mq7: [
    "Compare the percentage changes in price and quantity sold.",
    "A shop increases price by 2% and loses 3% of sales. Calculate the exact revenue change.",
    "Revenue becomes $1.02(0.97)=0.9894$ of its previous value, a fall of 1.06%.",
  ],
  mq9: [
    "Consider buyers who purchase a fixed quantity regardless of the price.",
    "What if supply is perfectly inelastic and demand slopes down?",
    "With output fixed, the buyer price is unchanged and sellers bear the full tax.",
  ],
};

function buildClaims(subject: SubjectId): QuestionTemplate<ExamQuestion>[] {
  if (subject === "general") return [];
  return quizzes[subject].flatMap((q) => {
    if (q.type !== "trueFalse" || !reasoning[q.id]) return [];
    const reasons = reasoning[q.id]!;
    const [cue, challenge, solution] = prompts[q.id]!;
    const verdict = q.answer ? "True." : "False.";
    const claim = "“" + q.prompt + "”";
    function written(
      id: string,
      stem: string,
      difficulty: ExamQuestion["difficulty"],
      points: string[],
    ): ExamQuestion {
      const marking = points.map((text, i) => ({
        id: id + "-m" + i,
        text,
        marks: text === verdict ? 1 : 2,
      }));
      const marks = marking.reduce((n, p) => n + p.marks, 0);
      return {
        id,
        origin: id,
        topic: q.topic,
        difficulty,
        stem,
        citations: q.citation ? [q.citation] : [],
        marks,
        answerLines: Math.ceil(marks * 1.2),
        parts: [],
        marking,
      };
    }
    const id = "claim-" + q.id;
    const task = "Assess this claim and justify your answer. " + claim;
    const criteria = [verdict, ...reasons];
    return [
      {
        ...written(id, task, q.difficulty, criteria),
        variants: {
          easier: written(
            id + "-e",
            claim + " Explain why this statement is " + verdict.toLowerCase() + " " + cue,
            "Easy",
            reasons,
          ),
          harder: written(
            id + "-h",
            claim + " Is this correct? Defend your decision. " + challenge,
            "Hard",
            [...criteria, solution],
          ),
          reworded: written(
            id + "-r",
            "Is the following statement true or false? Explain your decision. “" +
              q.variants.reworded.prompt +
              "”",
            q.difficulty,
            criteria,
          ),
        },
      },
    ];
  });
}
const bySubject = new Map(Object.keys(quizzes).map((key) => [key, buildClaims(key as SubjectId)]));
export const claims = (subject: SubjectId) => bySubject.get(subject) ?? [];
export const allClaims = [...bySubject.values()].flat();
