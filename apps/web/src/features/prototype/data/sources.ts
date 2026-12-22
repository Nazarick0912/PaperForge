import type { Source, FigureId, SubjectId, Citation } from "../types";

export const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
type Entry = [page: number, heading: string, excerpt: string];
type Visual =
  | [page: number, caption: string, figure: FigureId]
  | [page: number, caption: string, columns: string[], rows: string[][]];

function source(
  id: string,
  title: string,
  filename: string,
  kind: Source["kind"],
  courseCode: string,
  subject: SubjectId,
  unitCount: number,
  sizeLabel: string,
  age: number,
  entries: Entry[],
  images: Visual[],
  statusNote?: string,
): Source {
  return {
    id,
    title,
    filename,
    format: filename.split(".").pop() as Source["format"],
    kind,
    courseCode,
    subject,
    unitCount,
    sizeLabel,
    addedAt: daysAgo(age),
    status: statusNote ? "check" : "ready",
    statusNote,
    topics: entries.map(([, heading]) => heading),
    sections: entries.map(([page, heading, excerpt]) => ({
      id: id + "-p" + page,
      page,
      heading,
      excerpt,
    })),
    visuals: images.map(([page, caption, content, rows], i) => {
      const base = { id: id + "-v" + i, page, caption };
      return typeof content === "string"
        ? { ...base, kind: "figure", figureId: content }
        : { ...base, kind: "table", columns: content, rows: rows! };
    }),
  };
}
export const seedSources: Source[] = [
  source(
    "graphs",
    "Graph Algorithms and Minimum Spanning Trees",
    "CSC2103_week08_graphs.pdf",
    "Lecture notes",
    "CSC 2103",
    "algorithms",
    34,
    "2.4 MB",
    12,
    [
      [
        3,
        "Graph representation",
        "An undirected edge contributes one entry to each endpoint’s adjacency list. With $n$ vertices and $m$ edges, the lists use $\\Theta(n+m)$ space. A full adjacency matrix has $n^2$ entries.",
      ],
      [
        7,
        "Breadth-first search",
        "Mark a vertex when it enters the queue. A first-in, first-out queue visits successive distance layers, so the first path found to each vertex uses the fewest edges.",
      ],
      [
        11,
        "Shortest paths",
        "Dijkstra’s algorithm settles the vertex with the smallest tentative distance. Relaxing edge $uv$ replaces $d(v)$ with $\\min(d(v), d(u)+w(uv))$. This guarantee requires non-negative weights.",
      ],
      [
        14,
        "Spanning trees",
        "A spanning tree connects all $n$ vertices without cycles and has $n-1$ edges. A minimum spanning tree minimises the total weight of those edges.",
      ],
      [
        19,
        "Kruskal’s algorithm",
        "Scan edges in order of increasing weight. Accept an edge only if its endpoints belong to different components, then unite those components. Stop after $n-1$ successful unions in a connected graph.",
      ],
      [
        26,
        "Prim’s algorithm",
        "Grow one tree by adding a lightest edge across the cut between the tree and the remaining vertices. A unique lightest edge across any cut belongs to every minimum spanning tree.",
      ],
    ],
    [
      [11, "Link costs between six campus buildings", "weighted-graph"],
      [19, "Minimum-cost network after five unions", "mst-result"],
    ],
  ),
  source(
    "past",
    "CSC 2103 Final Examination 2024/2025",
    "CSC2103_final_2425.pdf",
    "Past paper",
    "CSC 2103",
    "algorithms",
    8,
    "486 KB",
    23,
    [
      [
        1,
        "Instructions",
        "Answer all questions in Sections A and B. Show intermediate steps for each trace. Use alphabetical order to break ties unless the question specifies another order.",
      ],
      [
        2,
        "Operation counts",
        "An algorithm compares every unordered pair of records exactly once. Derive its comparison count and state a tight asymptotic bound.",
      ],
      [
        4,
        "Search trees",
        "Insert the keys 8, 4, 12, 2, 6, 10 and 14 in that order into an empty binary search tree. List the keys visited when searching for 10.",
      ],
      [
        6,
        "Network design",
        "Six buildings need a single connected network. Use the graph on this page. Select links of minimum total cost and justify the exclusion of each cheaper link that you reject.",
      ],
      [
        8,
        "Algorithm selection",
        "A student proposes breadth-first search to find the cheapest bus journey. Discuss whether the proposal works when each bus charges a different fare.",
      ],
    ],
    [
      [4, "Tree after seven insertions", "binary-search-tree"],
      [6, "Available links and their costs", "weighted-graph"],
    ],
  ),
  source(
    "trees",
    "Search Trees and Algorithm Analysis",
    "CSC2103_trees_ch03.pdf",
    "Textbook chapter",
    "CSC 2103",
    "algorithms",
    24,
    "1.7 MB",
    16,
    [
      [
        2,
        "Growth rates",
        "Compare counts at the same input size. Doubling $n$ doubles $f(n)=n$, quadruples $g(n)=n^2$ and adds one to $\\log_2 n$.",
      ],
      [
        6,
        "Nested loops",
        "For each index $i$ from 1 to $n$, compare with the $n-i$ later entries. The triangle of comparisons contains $n(n-1)/2$ pairs.",
      ],
      [
        11,
        "Binary search trees",
        "At each key, smaller keys lie to the left and larger keys to the right. An inorder walk visits the left subtree, then the node, then the right subtree.",
      ],
      [
        17,
        "Deletion",
        "For a node with two children, copy its inorder successor and remove the original successor. This key is the leftmost key of the right subtree.",
      ],
      [
        21,
        "Tree height",
        "Measure height in edges. A search visits at most $h+1$ nodes. A chain of $n$ nodes has height $n-1$, whereas a perfect tree has $2^{h+1}-1$ nodes.",
      ],
    ],
    [
      [2, "Operation counts for inputs from 1 to 8", "growth-rates"],
      [11, "Search tree rooted at 8", "binary-search-tree"],
      [
        11,
        "Search paths from the root",
        ["Key", "Path", "Comparisons"],
        [
          ["8", "8", "1"],
          ["6", "8 → 4 → 6", "3"],
          ["14", "8 → 12 → 14", "3"],
        ],
      ],
    ],
    "Page 11 is a faint scan. Check the table before using it.",
  ),
  source(
    "eigen",
    "Eigenvalues and Diagonalisation",
    "MTH1204_eigenvalues.pdf",
    "Lecture notes",
    "MTH 1204",
    "linear-algebra",
    27,
    "1.8 MB",
    25,
    [
      [
        3,
        "Eigenvectors",
        "A non-zero vector $v$ is an eigenvector if $Av=\\lambda v$. The factor $\\lambda$ can be zero or negative. All solutions of $(A-\\lambda I)v=0$ form the eigenspace.",
      ],
      [
        8,
        "Characteristic polynomial",
        "Compute $\\det(\\lambda I-A)$. For a two by two matrix this gives $\\lambda^2-\\operatorname{tr}(A)\\lambda+\\det A$. A zero root signals a singular matrix.",
      ],
      [
        12,
        "Eigenspaces",
        "For $A=\\begin{pmatrix}2&1\\\\1&2\\end{pmatrix}$ the line $y=x$ is stretched by 3 while $y=-x$ is fixed pointwise. These lines give two independent directions.",
      ],
      [
        17,
        "Diagonalisation",
        "Arrange independent eigenvectors as the columns of $P$ and their eigenvalues in the same order along $D$. Then $AP=PD$ and $A=PDP^{-1}$.",
      ],
      [
        21,
        "Repeated roots",
        "A repeated eigenvalue need not supply enough independent eigenvectors. Compare the dimension of each eigenspace with the multiplicity of the corresponding root.",
      ],
      [
        25,
        "Matrix powers",
        "In a product of copies of $PDP^{-1}$, neighbouring factors $P^{-1}P$ cancel. For positive integers $k$, $A^k=PD^kP^{-1}$.",
      ],
    ],
    [
      [12, "A vector stretched by a factor of three", "eigenvectors"],
      [
        17,
        "Two independent directions",
        ["Vector", "Image", "Eigenvalue"],
        [
          ["(1, 1)", "(3, 3)", "3"],
          ["(1, −1)", "(1, −1)", "1"],
        ],
      ],
    ],
  ),
  source(
    "maps",
    "Linear Transformations",
    "MTH1204_week04_maps.pptx",
    "Lecture notes",
    "MTH 1204",
    "linear-algebra",
    42,
    "3.2 MB",
    30,
    [
      [
        4,
        "Linearity",
        "A linear map preserves sums and scalar multiples. In particular it must take the zero vector to the zero vector. This last test alone cannot establish linearity.",
      ],
      [
        12,
        "Standard matrix",
        "The columns of the standard matrix are the images of the standard basis vectors. For $T(x,y)=(2x+y,y)$ these are $(2,0)$ and $(1,1)$.",
      ],
      [
        20,
        "Area and orientation",
        "The unit square maps to a parallelogram whose area is the absolute determinant. A negative determinant reverses orientation, while a zero determinant collapses area.",
      ],
      [
        29,
        "Rank and nullity",
        "The kernel contains all inputs mapped to zero. Its dimension is the nullity. For a linear map with an $n$-dimensional domain, rank plus nullity equals $n$.",
      ],
      [
        36,
        "Composition",
        "For column vectors the rightmost matrix acts first. To undo a product of invertible maps, apply the inverse maps in reverse order.",
      ],
    ],
    [[20, "Unit square and its transformed edges", "unit-square-transform"]],
  ),
  source(
    "membrane",
    "Membrane Transport",
    "BIO1105_transport.pptx",
    "Lecture notes",
    "BIO 1105",
    "cell-biology",
    38,
    "4.6 MB",
    15,
    [
      [
        3,
        "Fluid mosaic",
        "Phospholipid heads interact with water. Their hydrophobic tails face one another in the bilayer core. Many lipids and proteins move laterally within this fluid sheet.",
      ],
      [
        8,
        "Simple diffusion",
        "Small non-polar molecules such as oxygen cross the lipid core readily. For a neutral solute the net passive flux follows the concentration gradient. At equilibrium, individual molecules still cross.",
      ],
      [
        14,
        "Facilitated diffusion",
        "Channels provide selective pores. Carriers bind a solute and change shape. Both allow passive transport down an electrochemical gradient. A fixed number of carriers limits the maximum rate.",
      ],
      [
        20,
        "Active transport",
        "The sodium-potassium pump uses one ATP per cycle to export three sodium ions and import two potassium ions. The resulting sodium gradient can drive secondary active uptake of glucose.",
      ],
      [
        28,
        "Tonicity",
        "A hypertonic bath draws water out of an animal cell. A hypotonic bath drives water in. Tonicity depends on effectively non-penetrating solutes over the period of observation.",
      ],
      [
        35,
        "Osmosis",
        "Water crosses a selectively permeable membrane towards lower water potential. At equal pressure this favours the side with a higher concentration of impermeant solute. Aquaporins increase water permeability.",
      ],
    ],
    [
      [3, "Phospholipid bilayer with a channel protein", "membrane-mosaic"],
      [28, "Animal cells in three different baths", "osmosis-cells"],
    ],
  ),
  source(
    "lab",
    "Lab Manual: Osmosis and Enzyme Kinetics",
    "BIO1105_practical_02.docx",
    "Lab manual",
    "BIO 1105",
    "cell-biology",
    19,
    "848 KB",
    28,
    [
      [
        2,
        "Experimental controls",
        "Cut equal cylinders of potato tissue from the same tuber. Blot the surface before each weighing. Keep temperature, bath volume and immersion time constant.",
      ],
      [
        5,
        "Mass change",
        "Report percentage change as $100(m_f-m_i)/m_i$. Estimate the bath concentration giving no net mass change by interpolating between measurements of opposite sign.",
      ],
      [
        9,
        "Initial rates",
        "Measure the slope of the early linear region of the product curve. Use a blank without enzyme to correct for background signal and keep the temperature and pH fixed.",
      ],
      [
        13,
        "Enzyme saturation",
        "For Michaelis–Menten kinetics, $v=V_{\\max}[S]/(K_m+[S])$. The initial rate reaches half the limiting rate when $[S]=K_m$. Doubling active enzyme concentration doubles the limiting rate.",
      ],
      [
        17,
        "Competitive inhibition",
        "A reversible competitive inhibitor increases the apparent $K_m$ while leaving $V_{\\max}$ unchanged. At high substrate concentration the effect on rate becomes small.",
      ],
    ],
    [
      [
        5,
        "Potato cylinders after 30 minutes",
        ["Sucrose (M)", "Initial (g)", "Final (g)"],
        [
          ["0.1", "5.00", "5.40"],
          ["0.3", "5.00", "5.10"],
          ["0.5", "5.00", "4.90"],
        ],
      ],
      [13, "Initial rate against substrate concentration", "michaelis-menten"],
    ],
  ),
  source(
    "elasticity",
    "Elasticity of Demand",
    "ECO1101_reading_05.docx",
    "Reading",
    "ECO 1101",
    "microeconomics",
    14,
    "284 KB",
    18,
    [
      [
        2,
        "Price elasticity",
        "Price elasticity of demand is the percentage change in quantity demanded divided by the percentage change in price, other things equal. Use the absolute value when classifying the response.",
      ],
      [
        5,
        "Midpoint method",
        "Divide each change by the average of the two endpoint values. Reversing the direction of the comparison changes both signs and leaves the arc elasticity unchanged.",
      ],
      [
        8,
        "Point elasticity",
        "At a point on a smooth demand curve, $E_d=(dQ/dP)(P/Q)$. Even with a constant slope, the ratio $P/Q$ changes as we move along a straight demand curve.",
      ],
      [
        10,
        "Total revenue",
        "Total revenue equals price times quantity sold. A small price rise reduces revenue on an elastic segment and raises it on an inelastic segment.",
      ],
      [
        13,
        "Substitutes",
        "More close substitutes usually make demand more price responsive. Positive cross-price elasticity indicates substitutes and negative cross-price elasticity indicates complements, other things equal.",
      ],
    ],
    [
      [8, "Two demand curves through the same price and quantity", "demand-elasticity"],
      [
        5,
        "Ticket sales on two comparable days",
        ["Price (RM)", "Tickets"],
        [
          ["10", "100"],
          ["12", "80"],
        ],
      ],
    ],
  ),
  source(
    "market",
    "Market Equilibrium and Welfare",
    "ECO1101_week06_market.pdf",
    "Lecture notes",
    "ECO 1101",
    "microeconomics",
    22,
    "1.3 MB",
    31,
    [
      [
        3,
        "Market clearing",
        "At equilibrium, quantity demanded equals quantity supplied. In our produce market $Q_d=120-2P$ and $Q_s=2P$, where $P$ is RM per crate and quantities are crates per day.",
      ],
      [
        6,
        "Demand shifts",
        "A change in income shifts demand for a normal good in the same direction as income. A change in the good’s own price instead causes movement along a given demand curve.",
      ],
      [
        9,
        "Price controls",
        "A binding price ceiling lies below equilibrium and creates a shortage. A binding floor above equilibrium creates a surplus. Without outside purchases, trades cannot exceed the smaller quantity.",
      ],
      [
        13,
        "Economic surplus",
        "Consumer surplus measures willingness to pay above price. Producer surplus measures price above marginal cost. With linear curves, both areas at a competitive equilibrium are triangles.",
      ],
      [
        17,
        "Unit taxes",
        "A unit tax creates a wedge between the buyer’s price and the seller’s receipt. Revenue is the tax per unit times the quantity traded. The less elastic side usually bears more of the burden.",
      ],
      [
        21,
        "Deadweight loss",
        "When tax removes mutually beneficial trades in a competitive market with no externalities, the lost gains are deadweight loss. For straight lines the lost area is half the wedge times the quantity reduction.",
      ],
    ],
    [
      [3, "Daily market for crates of produce", "market-equilibrium"],
      [
        9,
        "Quantities at posted prices",
        ["Price (RM)", "Demand", "Supply"],
        [
          ["20", "80", "40"],
          ["30", "60", "60"],
          ["40", "40", "80"],
        ],
      ],
    ],
  ),
];
export function reference(sourceId: string, page: number): { citation: Citation; topic: string } {
  const section = seedSources.find((s) => s.id === sourceId)?.sections.find((s) => s.page === page);
  if (!section) throw new Error("Missing section " + sourceId + " " + page);
  return { citation: { sourceId, page, snippet: section.excerpt }, topic: section.heading };
}
export function recogniseSubject(filename: string, courseCode = ""): SubjectId {
  const text = filename.toLowerCase();
  const subjects: [SubjectId, RegExp][] = [
    [
      "algorithms",
      /\b(?:csc\W*2103|algorithms?|graphs?|trees?|dijkstra|kruskal|data\W*structures?|sorting|complexity|mst|bfs|bst)\b/,
    ],
    [
      "linear-algebra",
      /\b(?:mth\W*1204|algebra|matrix|matrices|eigen\w*|diagonali\w*|linear|vectors?|determinants?)\b/,
    ],
    [
      "cell-biology",
      /\b(?:bio\W*1105|biolog\w*|cells?|cellular|membranes?|osmo\w*|enzymes?|proteins?|diffusion|kinetics)\b/,
    ],
    [
      "microeconomics",
      /\b(?:eco\W*1101|(?:micro)?economics|elasticity|welfare|demand|supply|markets?|equilibrium)\b/,
    ],
  ];
  const match = (s: string) => subjects.find(([, pattern]) => pattern.test(s))?.[0];
  return match(text.replaceAll("_", " ")) ?? match(courseCode.toLowerCase()) ?? "general";
}
export function sectionsForUpload(subject: SubjectId, title: string) {
  if (subject === "general") {
    const item = source(
      "reading",
      title,
      "reading.pdf",
      "Reading",
      "",
      "general",
      12,
      "",
      0,
      [
        [
          1,
          "Key terms",
          "In “" +
            title +
            "”, a specialist term can have a narrower meaning than its everyday use. Borderline cases reveal which features are essential to the definition.",
        ],
        [
          4,
          "Evidence",
          "A claim links an observation to an explanation. The same observation can support rival explanations, so a useful test is one on which their predictions differ.",
        ],
        [
          7,
          "Applications",
          "A successful application depends on which features the new case shares with the original. Similar outcomes alone do not establish that the same process produced them.",
        ],
        [
          11,
          "Limitations",
          "The conclusion holds only while its assumptions are satisfied. A case outside those conditions may limit its reach without contradicting the original claim.",
        ],
      ],
      [
        [
          4,
          "Reading guide",
          ["Question", "Look for"],
          [
            ["What is claimed?", "A testable statement"],
            ["What supports it?", "An observation or a reason"],
            ["Where does it apply?", "A stated condition"],
          ],
        ],
      ],
    );
    return uploadContents(item);
  }
  const candidates = seedSources.filter((s) => s.subject === subject && s.kind !== "Past paper");
  const words = title
    .toLowerCase()
    .split(/[\W_]+/)
    .filter((word) => word.length > 3);
  const score = (s: Source) =>
    words.filter((word) => [s.title, ...s.topics].join(" ").toLowerCase().includes(word)).length;
  return uploadContents(candidates.sort((a, b) => score(b) - score(a))[0]!);
}
function uploadContents({ topics, sections, visuals, unitCount }: Source) {
  return structuredClone({ topics, sections, visuals, unitCount });
}
