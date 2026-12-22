import type { Source } from "../types";
import { matches, words } from "./intent";

type Exercise = [prompt: string, method: string, answer: string];
const exercises: Record<string, Exercise> = {
  "Graph representation": [
    "A network has eight undirected links and five vertices. Compare the neighbour count with the size of a full adjacency matrix.",
    "Count two neighbour entries per edge, giving 16.",
    "The matrix has 25 cells, nine more than the number of entries.",
  ],
  "Breadth-first search": [
    "Give an example where a route with fewer hops costs more. Which route does BFS find?",
    "For instance, a direct link costs 8 and two successive links cost 3 each.",
    "BFS finds the one-hop route although the detour costs only 6.",
  ],
  "Shortest paths": [
    "A tentative distance is 13. A settled vertex at distance 6 offers an edge of weight 4. Calculate the revised distance.",
    "The route through the settled vertex costs 6 + 4 = 10.",
    "The smaller of 13 and 10 is 10.",
  ],
  "Spanning trees": [
    "A connected graph has eight vertices and eight edges. How many independent cycles does it contain?",
    "A spanning tree on eight vertices has seven edges.",
    "The one remaining edge creates one independent cycle.",
  ],
  "Kruskal’s algorithm": [
    "Construct an example of a three-edge cycle. Use distinct weights and identify which edge Kruskal rejects if these are the only edges.",
    "For example, take AB of weight 1, BC of weight 3 and CA of weight 4.",
    "AB and BC already connect A and C, so CA is rejected.",
  ],
  "Prim’s algorithm": [
    "Prim’s tree contains P and Q. The only links are PQ (1), PR (6), QS (4) and RS (2). Which edge enters next and why?",
    "PQ is internal and RS lies outside. Only PR and QS cross the cut.",
    "QS costs 4, less than 6 for PR.",
  ],
  "Growth rates": [
    "Give an example of a count that rises by a factor of eight when input size doubles. Verify the factor.",
    "A cubic count such as $n^3$ suffices.",
    "$(2n)^3=8n^3$.",
  ],
  "Nested loops": [
    "A loop compares each of 12 records with each later record once. Derive the comparison count.",
    "The counts decrease from 11 to 1.",
    "The sum is $12(11)/2=66$.",
  ],
  "Binary search trees": [
    "Insert 7, 3 and 5 into an empty binary search tree. Trace the insertion of 5.",
    "5 is less than 7, so move to its left child 3.",
    "5 is greater than 3, so attach it as the right child of 3.",
  ],
  Deletion: [
    "Give an example of deleting a root with two children using its successor.",
    "For example, take root 5 with children 2 and 7.",
    "Copy 7 to the root and remove the old 7. The left child remains 2.",
  ],
  "Tree height": [
    "Find the edge height of a perfect binary tree with 31 nodes.",
    "Set $2^{h+1}-1=31$.",
    "$2^{h+1}=32$, so $h=4$.",
  ],
  Eigenvectors: [
    "Give a non-zero eigenvector of the diagonal matrix with entries 4 and 7. Verify its eigenvalue.",
    "For example, choose $(1,0)^T$.",
    "Its image is $(4,0)^T$, so the eigenvalue is 4.",
  ],
  "Characteristic polynomial": [
    "Use trace 9 and determinant 14 to find both eigenvalues of a two by two matrix.",
    "The polynomial is $t^2-9t+14$.",
    "Factoring gives $(t-2)(t-7)$, hence 2 and 7.",
  ],
  Eigenspaces: [
    "For $T(x,y)=(3x,y)$, describe the eigenspace for 3.",
    "Set $y=3y$, which forces $y=0$.",
    "The space is the line spanned by $(1,0)$.",
  ],
  Diagonalisation: [
    "Give an example of a diagonal matrix unchanged by swapping the order of its two eigenvalues. Explain.",
    "Take the two by two identity matrix.",
    "Both diagonal entries are 1, so exchanging them leaves the matrix unchanged.",
  ],
  "Repeated roots": [
    "Give an example of a two by two matrix with a repeated eigenvalue and two independent eigenvectors.",
    "For example, use $2I$ with eigenvalue 2 twice.",
    "The two standard basis vectors are independent eigenvectors.",
  ],
  "Matrix powers": [
    "For non-zero $v$ with $Av=-2v$, calculate $A^3v$.",
    "The second application gives $4v$.",
    "The third gives $-8v$.",
  ],
  Linearity: [
    "Give an example of a map fixing zero that fails the scalar law.",
    "For example, $f(x)=x^2$ sends zero to zero.",
    "$f(2)=4$ differs from $2f(1)=2$.",
  ],
  "Standard matrix": [
    "Find the columns of the standard matrix for $T(x,y)=(3x-y,2y)$.",
    "The first column is $T(1,0)=(3,0)$.",
    "The second is $T(0,1)=(-1,2)$.",
  ],
  "Area and orientation": [
    "A planar map has determinant −4. Find the image area of a triangle of area 3 and describe the orientation.",
    "Area scales by the absolute determinant, giving 12.",
    "The negative sign reverses orientation.",
  ],
  "Rank and nullity": [
    "A linear map out of a six-dimensional space has rank 4. Find the dimension of its kernel.",
    "Rank and nullity sum to the domain dimension.",
    "The nullity is 6 − 4 = 2.",
  ],
  Composition: [
    "Give two linear maps of the plane whose order matters. Verify this on one vector.",
    "For example, swap coordinates and double the first coordinate.",
    "On (1,0), swapping first gives (0,1) and doubling first gives (0,2).",
  ],
  "Fluid mosaic": [
    "Give an example of motion allowed by the fluid mosaic model and describe how to detect it.",
    "Lipids can move laterally in one leaflet.",
    "A fluorescent lipid marker spreads beyond its original patch.",
  ],
  "Simple diffusion": [
    "Give an example of a molecule that crosses a protein-free bilayer and explain why.",
    "Oxygen is a suitable example.",
    "Its small, non-polar molecules dissolve in the lipid core.",
  ],
  "Facilitated diffusion": [
    "Give an example of passive transport through a protein. Identify the driving force.",
    "Potassium ions can pass through an open potassium channel.",
    "An electrochemical gradient drives the net movement.",
  ],
  "Active transport": [
    "How many ions of each kind cross during 30 cycles of the sodium-potassium pump?",
    "Three sodium ions leave per cycle, giving 90.",
    "Two potassium ions enter per cycle, giving 60.",
  ],
  Tonicity: [
    "Give an example of a hypertonic bath for a cell containing 300 mOsm/L of impermeant solute. Predict the volume change.",
    "A bath with 400 mOsm/L of impermeant solute is hypertonic.",
    "Water leaves and cell volume decreases.",
  ],
  Osmosis: [
    "Give an example of osmosis across a membrane permeable to water only. Specify the direction at equal pressure.",
    "For example, separate water from a sucrose solution.",
    "Net flow is towards the solution of lower water potential, the sucrose side.",
  ],
  "Experimental controls": [
    "Give an example of a variable to control when comparing potato cylinders in two baths. Explain why.",
    "Keep cylinder dimensions the same.",
    "This controls surface area relative to volume and hence the rate of exchange.",
  ],
  "Mass change": [
    "A sample falls from 8.00 g to 7.60 g. Calculate the signed percentage change.",
    "The change is −0.40 g.",
    "Divide by 8.00 and multiply by 100 to obtain −5%.",
  ],
  "Initial rates": [
    "Product rises from 2 to 20 µmol in 30 seconds. A blank adds 3 µmol in that time. Find the corrected mean rate.",
    "Subtract the baseline and blank to obtain 15 µmol.",
    "Divide by 30 seconds to obtain 0.5 µmol per second.",
  ],
  "Enzyme saturation": [
    "An enzyme has a limiting rate of 90 µmol per minute. Find its Michaelis–Menten rate at $S=2K_m$.",
    "The fraction is $2K_m/(K_m+2K_m)=2/3$.",
    "The rate is 60 µmol per minute.",
  ],
  "Competitive inhibition": [
    "Give an example of a kinetic change consistent with reversible competitive inhibition.",
    "For example, the apparent half-rate concentration doubles.",
    "The limiting rate stays the same at high substrate concentration.",
  ],
  "Price elasticity": [
    "Sales drop by 8% after a price increase of 4%. Estimate signed price elasticity and classify demand.",
    "The ratio is −8/4 = −2.",
    "The magnitude exceeds 1, so demand is elastic.",
  ],
  "Midpoint method": [
    "A fare rises from RM 6 to RM 10. Calculate the midpoint percentage change.",
    "The average price is RM 8.",
    "The change is RM 4, giving 50% of the average.",
  ],
  "Point elasticity": [
    "Calculate point price elasticity at RM 10 for $Q=80-2P$.",
    "At RM 10, quantity is 60 and the slope is −2.",
    "The elasticity is $-2(10/60)=-1/3$.",
  ],
  "Total revenue": [
    "A shop cuts its RM 10 price by 20%. How many sales would match the revenue from 120 units at the old price?",
    "Revenue was RM 1,200 and the new price is RM 8.",
    "The shop needs 150 sales.",
  ],
  Substitutes: [
    "Give an example of two substitutes. Predict the sign of their cross-price elasticity.",
    "For instance, two brands of bottled water.",
    "A rise in the price of one increases demand for the other, giving a positive sign.",
  ],
  "Market clearing": [
    "Find the market clearing price and quantity for $Q_d=90-P$ and $Q_s=2P$.",
    "Equating quantities gives $90=3P$, so price is 30.",
    "At this price 60 units trade.",
  ],
  "Demand shifts": [
    "Give an example of a change that shifts demand for a normal good. Identify the direction.",
    "An increase in household income suffices.",
    "Demand shifts right because buyers want more at every given price.",
  ],
  "Price controls": [
    "At a legal maximum price, buyers demand 85 units and sellers offer 60. Calculate the shortage and maximum legal sales.",
    "The shortage is 85 − 60 = 25 units.",
    "Supply limits sales to 60 units.",
  ],
  "Economic surplus": [
    "A buyer values an item at RM 35 and a seller incurs RM 16 in cost. At RM 20, calculate each party’s surplus.",
    "The buyer gains RM 35 − RM 20 = RM 15.",
    "The seller gains RM 20 − RM 16 = RM 4.",
  ],
  "Unit taxes": [
    "Buyers pay RM 12 and sellers retain RM 9 per unit after a tax. Calculate tax revenue on 80 units.",
    "The tax wedge is RM 3.",
    "Receipts are RM 3 times 80, or RM 240.",
  ],
  "Deadweight loss": [
    "A unit tax of RM 8 reduces trade by 12 units in a linear market with no other distortions. Calculate the loss of surplus.",
    "The lost trades form a triangle of base 12 and height 8.",
    "The area is RM 48.",
  ],
};

export function exercise(
  sources: Source[],
  topic: string,
  context: string,
  example = false,
  numeric = false,
) {
  const terms = new Set(words(context));
  return sources
    .flatMap((s) =>
      s.sections.flatMap((section) => {
        const task = exercises[section.heading];
        if (!task) return [];
        const [stem, method, answer] = task;
        if (
          !matches(topic, section.heading, stem) ||
          (example && !/example/i.test(stem)) ||
          (numeric && !/\d/.test(stem))
        )
          return [];
        const score =
          Number(matches(topic, section.heading)) * 20 +
          words(section.heading).filter((t) => terms.has(t)).length * 5 +
          words(stem).filter((t) => terms.has(t)).length;
        return [
          {
            stem,
            method,
            answer,
            score,
            topic: section.heading,
            origin: "task:" + section.id,
            citation: { sourceId: s.id, page: section.page, snippet: section.excerpt },
          },
        ];
      }),
    )
    .sort((a, b) => b.score - a.score)[0];
}
