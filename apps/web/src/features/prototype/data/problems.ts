import { exam, type Ref } from "./bank";

// Each case can stand alone as a short answer, or lead into two further tasks.
type Task = [string, string, string];
export function problem(
  id: string,
  ref: Ref,
  advanced: string,
  hint: string,
  alternate: string,
  scenario: string,
  first: Task,
  second: Task,
  third: Task,
) {
  return exam(id, ref, advanced, hint, "Medium", scenario, alternate, first, second, third);
}

export const networks = [
  problem(
    "tree-recursion",
    ["trees", 2],
    "A routine makes three comparisons to halve a set of 64 records. It repeats this step until one record remains.",
    "List the input sizes after each halving, starting with 64.",
    "A search starts with 64 records and halves the input at each step until one item remains. Each step costs three comparisons.",
    "A search starts with 64 records. One step halves the current number of records at a cost of three comparisons. Stop at one record.",
    [
      "How many steps and comparisons are needed for 64 records?",
      "The sizes after each step are 32, 16, 8, 4, 2 and 1.",
      "Six steps cost 18 comparisons.",
    ],
    [
      "Derive the comparison count for an initial size of $2^k$ and give its growth class.",
      "Each step lowers the exponent by one, so the count is $3k$.",
      "Because $k=\\log_2 n$, the cost is logarithmic.",
    ],
    [
      "For 65 records, round each halved size upwards. How many extra comparisons are needed relative to 64?",
      "The sizes are 33, 17, 9, 5, 3, 2 and 1.",
      "One extra step adds three comparisons.",
    ],
  ),
  problem(
    "tree-delete",
    ["trees", 17],
    "An empty binary search tree receives 20, 8, 30, 25 and 27 in sequence. Without rebalancing, delete the root using its inorder successor.",
    "The replacement is the smallest key larger than 20.",
    "Insert 20, 8, 30, 25 and 27 in order, without rotations. Delete 20 using its successor.",
    "A binary search tree has root 20, left child 8 and right child 30. The left child of 30 is 25, whose right child is 27. Delete 20 using its successor.",
    [
      "Which key replaces the root? Explain the choice.",
      "Move to the right subtree rooted at 30.",
      "The leftmost key there is 25, the smallest key above 20.",
    ],
    [
      "How should the original position of the replacement be repaired? Give the new preorder traversal.",
      "Move 27 to the left link of 30.",
      "The preorder is 25, 8, 30, 27.",
    ],
    [
      "A student simply clears the old link to the replacement. Which search would now fail incorrectly? Trace it.",
      "The omitted subtree contains 27.",
      "A search for 27 moves from 25 to 30 and incorrectly ends at an empty left link.",
    ],
  ),
  problem(
    "network-components",
    ["graphs", 14],
    "A network has three connected components of five, four and three buildings. Any two buildings in different components can be linked.",
    "Treat each connected group as one vertex.",
    "Twelve buildings form three separate networks of sizes 5, 4 and 3. Each network is connected.",
    "A campus has twelve buildings in three connected groups. The groups contain five, four and three buildings.",
    [
      "Find the minimum number of new links needed to connect the groups. Explain the lower bound.",
      "One link reduces the component count by at most one.",
      "Two suffice by joining the first group to each of the others.",
    ],
    [
      "How many existing links would you retain if the completed network must be a tree?",
      "Within the groups retain spanning trees with four, three and two links.",
      "Nine old links and the two new ones give eleven in total.",
    ],
    [
      "Suppose the network must survive the loss of any one new link. Revise your design.",
      "Connect the three groups in a triangle.",
      "Two links leave a bridge, whereas any two sides of the triangle still connect the groups.",
    ],
  ),
  problem(
    "network-bridge",
    ["graphs", 19],
    "A pair of islands can be joined by cables costing 7 and 11. Every internal edge costs less than 7. The minimum spanning trees within the two islands cost 18 and 24.",
    "Decide which group of edges Kruskal examines before it reaches the first cable.",
    "Two islands each have a connected network. Their minimum spanning trees cost 18 and 24. Internal links cost less than 7. The only possible crossings cost 7 and 11.",
    "Two connected islands have internal minimum network costs of 18 and 24. Only two cables can link them, costing 7 and 11. Each internal edge costs less than 7.",
    [
      "Describe the state of Kruskal’s algorithm just before it examines either cable.",
      "All internal edges have been considered, producing a spanning tree on each island.",
      "The forest has two components and costs 42.",
    ],
    [
      "Which cables are selected and what does the final network cost?",
      "The cable costing 7 joins the components, giving 49.",
      "The cable costing 11 would close a cycle.",
    ],
    [
      "If both cables cost 7, what can you conclude about uniqueness?",
      "Each cable gives a tree of the same minimum cost.",
      "There are at least two solutions, possibly more if internal trees also vary.",
    ],
  ),
  problem(
    "tree-budget",
    ["trees", 2],
    "Compare operation counts of $8n$ and $n^2$ for integer inputs $n>0$.",
    "Set the two counts equal, then cancel a factor of $n$.",
    "For each positive integer input size $n$, method A uses $8n$ operations and method B uses $n^2$.",
    "A service compares implementations costing $8n$ and $n^2$ operations for positive integer $n$.",
    [
      "Find the break-even input size. Which implementation wins on either side?",
      "Dividing by positive $n$ gives equality at 8.",
      "The quadratic count is lower below 8 and the linear count is lower above 8.",
    ],
    [
      "With a budget of 1,024 operations, find the largest input for each.",
      "The linear implementation permits $1024/8=128$.",
      "The quadratic implementation permits $\\sqrt{1024}=32$.",
    ],
    [
      "A third implementation costs $n\\log_2 n$. Compare it with the linear one for powers of two.",
      "The ratio is $\\log_2(n)/8$.",
      "The third method wins below 256. They tie at 256, and the linear method wins above it.",
    ],
  ),
  problem(
    "tree-path",
    ["trees", 11],
    "In a binary search tree with distinct keys, a search for 31 starts by comparing it with 40, 20, 35 and 25 in sequence.",
    "Track the last left turn and the last right turn separately.",
    "In a binary search tree with distinct keys the first four keys compared with target 31 are 40, 20, 35 and 25.",
    "A search for 31 in a binary search tree with distinct keys visits 40, 20, 35 and 25, in that order.",
    [
      "Give the interval of possible keys for the next node. Justify both bounds.",
      "The search turns right at 25, so the key exceeds 25.",
      "It remains in the left subtree of 35, so the key is less than 35.",
    ],
    [
      "Could the search visit 33 and then 34? Explain.",
      "33 lies in the permitted interval.",
      "31 is below 33, so the next node cannot be 34.",
    ],
    [
      "Give the shortest possible continuation for a successful search and for an unsuccessful one.",
      "A right child of 25 with key 31 ends a successful search.",
      "A missing right child ends an unsuccessful search without another comparison.",
    ],
  ),
  problem(
    "tree-orders",
    ["trees", 11],
    "An empty binary search tree receives the sequence 6, 2, 9, 4. No rotations occur.",
    "Start with 6 at the root and compare each new key from there.",
    "Build a binary search tree without rebalancing. Take 6 as the root, then insert 2, 9 and 4.",
    "Insert 6, 2, 9 and 4 into an empty binary search tree, in that order, without rotations.",
    [
      "Sketch the tree and give the insertion path for 4.",
      "The root is 6 with children 2 and 9.",
      "The path goes left at 6 and right at 2, where 4 is inserted.",
    ],
    [
      "List all insertion orders that give this tree.",
      "6 must be first and 2 must precede 4.",
      "The suffixes are (2,4,9), (2,9,4) and (9,2,4).",
    ],
    [
      "Can an inorder list distinguish these orders? Explain.",
      "All yield 2, 4, 6, 9.",
      "Inorder records the sorted keys and loses insertion history.",
    ],
  ),
  problem(
    "tree-loop",
    ["trees", 6],
    "A routine scans records 1 through $k$ on each of $n$ passes, with $1\\le k\\le n$.",
    "Multiply the number of passes by the number of records scanned per pass.",
    "An algorithm makes $n$ passes. On each pass it visits records 1 to $k$, where $1\\le k\\le n$.",
    "An outer loop runs $n$ times. Each pass scans the first $k$ records, where $1\\le k\\le n$.",
    [
      "Give the exact visit count and a tight bound when $k=5$ is fixed.",
      "There are $nk$ visits.",
      "With $k=5$ the count is $5n$, hence linear.",
    ],
    [
      "Compare this with $k=\\lfloor n/2\\rfloor$ for even and odd $n$.",
      "Even inputs require $n^2/2$ visits.",
      "Odd inputs require $n(n-1)/2$, also quadratic.",
    ],
    [
      "For $n=150$, how large may $k$ be under a budget of 10,000 visits?",
      "The constraint is $150k\\le10000$.",
      "66 fits with 9,900 visits and 67 would need 10,050.",
    ],
  ),
  problem(
    "network-relax",
    ["graphs", 11],
    "The directed graph consists of four arcs, S to A of cost 2, S to B of cost 6, B to A of cost −5 and A to T of cost 1.",
    "Compare the direct route SA with the route SBA first.",
    "The only directed arcs are S to A (2), S to B (6), B to A (−5) and A to T (1).",
    "A directed network has edges $SA=2$, $SB=6$, $BA=-5$ and $AT=1$. There are no other edges.",
    [
      "Give the true shortest distances from S to A and T.",
      "The route through B reaches A at cost $6-5=1$.",
      "Continuing to T costs 2 in total.",
    ],
    [
      "Trace Dijkstra’s algorithm with permanent settlement. Where does the error first occur?",
      "After S it settles A at 2, then T at 3, before reaching B.",
      "The later improvement through B cannot correct the settled label at A.",
    ],
    [
      "Would adding 5 to every edge preserve the best path to A?",
      "The direct edge would cost 7 and the path via B would cost 11.",
      "The direct route becomes cheaper because the increase is charged once per edge.",
    ],
  ),
];

export const matrices = [
  problem(
    "eigen-zero",
    ["eigen", 12],
    "Use the linear transformation $A$ given by $(x,y)^T\\mapsto(x-y,2x-2y)^T$.",
    "Set both output coordinates equal to zero.",
    "For $A$, the first output coordinate is $x-y$ and the second is twice that value.",
    "The matrix $A$ acts by $A(x,y)^T=(x-y,2x-2y)^T$.",
    [
      "Find the eigenspace for zero and give a non-zero vector in it.",
      "Setting the output to zero gives $x=y$.",
      "The eigenspace is the line spanned by $(1,1)^T$.",
    ],
    [
      "Verify that $(1,2)^T$ is an eigenvector. Can the two directions form a basis?",
      "Its image is $(-1,-2)^T$, so the eigenvalue is $-1$.",
      "The vectors are not parallel, hence form a basis of the plane.",
    ],
    [
      "Describe $A^2$ geometrically.",
      "It kills the first direction and fixes the second.",
      "It projects onto the line $y=2x$ parallel to $y=x$.",
    ],
  ),
  problem(
    "eigen-order",
    ["eigen", 17],
    "A planar map $A$ doubles $u$ and sends $v$ to $-v$, where $u,v$ form a basis. A proposed diagonalisation uses $P=[v\\ u]$ and $D=\\operatorname{diag}(2,-1)$.",
    "The first column of $AP$ is $Av$. Compare it with the first column of $PD$.",
    "In the plane $u,v$ are independent, with $Au=2u$ and $Av=-v$. A proposed diagonalisation pairs the columns $v,u$ of $P$ with diagonal entries $2,-1$ of $D$, in that order.",
    "Independent vectors $u,v$ in the plane satisfy $Au=2u$ and $Av=-v$. A student takes $P=[v\\ u]$ and $D=\\operatorname{diag}(2,-1)$.",
    [
      "Use the first columns of $AP$ and $PD$ to test the proposed diagonalisation.",
      "The first column of $AP$ is $-v$.",
      "The first column of $PD$ is $2v$, so the proposed order fails.",
    ],
    [
      "Keep $P$ fixed. Correct $D$ and verify both columns.",
      "The correct order is $\\operatorname{diag}(-1,2)$.",
      "Both products now have columns $-v$ and $2u$.",
    ],
    [
      "What happens if the first column of $P$ is doubled?",
      "The rescaled vector remains an eigenvector for $-1$.",
      "Independence is preserved, so the same diagonal matrix works.",
    ],
  ),
  problem(
    "map-measurements",
    ["maps", 4],
    "Measurements of a linear map give images $(4,3)$ and $(2,1)$ for inputs $(1,1)$ and $(1,-1)$ respectively.",
    "Average the two input vectors first.",
    "For a linear transformation $T$, $T(1,1)=(4,3)$ and $T(1,-1)=(2,1)$.",
    "A linear map sends $(1,1)$ to $(4,3)$ and $(1,-1)$ to $(2,1)$.",
    [
      "Find the image of $(1,0)$ without solving for the full matrix.",
      "The input is half the sum of the two given inputs.",
      "Linearity gives half the sum of the images, $(3,2)$.",
    ],
    [
      "A third measurement reports $(0,1)\\mapsto(1,2)$. Is it consistent?",
      "The input is half the difference of the given inputs.",
      "Its image must be $(1,1)$, contradicting the measurement.",
    ],
    [
      "Explain why the first two measurements uniquely specify a linear map.",
      "The input vectors have determinant $-2$ and form a basis.",
      "Every input is a unique linear combination, which fixes its image.",
    ],
  ),
  problem(
    "map-flatten",
    ["maps", 20],
    "The matrix of a planar map has rows $(1,2)$ and $(3,k)$ for a real number $k$.",
    "Set the determinant of the transformation matrix equal to zero.",
    "Consider the family of linear maps $T(x,y)=(x+2y,3x+ky)$ with real parameter $k$.",
    "A transformation sends $(x,y)$ to $(x+2y,3x+ky)$.",
    [
      "Determine when a square of positive area collapses to a line.",
      "The determinant is $k-6$, zero only at $k=6$.",
      "At that value every output satisfies $v=3u$ and the map is non-zero.",
    ],
    [
      "Find all values of $k$ that preserve area. Which preserve orientation as well?",
      "Solves $|k-6|=1$ for 5 and 7.",
      "Only 7 gives a positive determinant.",
    ],
    [
      "Does preserving area guarantee that the unit square stays square?",
      "The first edge becomes $(1,3)$ of length $\\sqrt{10}$.",
      "A square of area one must have side length one, so neither image is square.",
    ],
  ),
];
