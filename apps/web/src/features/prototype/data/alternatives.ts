import { exam } from "./bank";
import { problem } from "./problems";
export const networksCases = [
  exam(
    "network-tie",
    ["graphs", 7],
    "The labels show journey times in minutes for two-way bus links. Starting at A, use breadth-first search with alphabetically ordered neighbour lists.",
    "Record the queue immediately after processing A.",
    "Medium",
    "Each link shows the travel time in minutes between two bus stops in either direction. Run breadth-first search from A, scanning neighbours alphabetically.",
    "Start at A and visit neighbours in alphabetical order using breadth-first search. The diagram gives journey times in minutes for two-way routes.",
    [
      "Give the distance layers and the first parent recorded for D.",
      "The layers are A, then B and C, then D, then E.",
      "B is processed before C and first discovers D.",
    ],
    [
      "What happens when C inspects D? Explain why the queue needs only one copy of D.",
      "D is already marked when B puts it in the queue, so C skips it.",
      "The path through C also takes two hops and cannot improve the recorded distance.",
    ],
    [
      "If all neighbour lists are scanned in reverse alphabetical order, compare the two routes to E by time and hop count.",
      "C now discovers D first, so the route becomes A, C, D, E.",
      "It takes $3+4+5=12$ minutes instead of $8+6+5=19$. Both routes take three hops.",
    ],
    "bus-stops",
  ),
  problem(
    "tree-range",
    ["trees", 11],
    "Insert the sequence 30, 15, 40, 8, 22, 35, 50 into an empty binary search tree without rebalancing.",
    "Compare both endpoints of the interval with the root before descending.",
    "A catalogue stores keys in a binary search tree. The root is 30, with children 15 and 40. The children of 15 are 8 and 22. The children of 40 are 35 and 50.",
    "Build a binary search tree by inserting 30, 15, 40, 8, 22, 35 and 50 in that order without rotations.",
    [
      "Report the keys from 20 through 36 in ascending order. Name the traversal that gives this order.",
      "The qualifying keys are 22, 30 and 35.",
      "An inorder walk visits smaller keys before their parent and larger keys afterwards.",
    ],
    [
      "Which subtrees can you skip at 15 and 40 without inspecting their children? Give a reason for each.",
      "At 15 skip the left subtree because all its keys are below 20.",
      "At 40 skip the right subtree because all its keys exceed 36.",
    ],
    [
      "If the range changes to 30 through 36, which entire branch at the root can you skip and why is 30 still reported?",
      "Every key in the left branch is strictly smaller than 30, so skip it.",
      "The lower bound is inclusive, so report the root itself.",
    ],
  ),
];
export const matricesCases = [
  problem(
    "eigen-stability",
    ["eigen", 25],
    "Apply a matrix $A$ repeatedly to $u+8v$, where $u,v$ are independent, $Au=u$ and $Av=-v/2$.",
    "Track the two components separately and keep the sign of each factor.",
    "For independent vectors $u,v$, a matrix satisfies $Au=u$ and $Av=-v/2$. Starting with $u+8v$, apply $A$ repeatedly.",
    "A state starts at $x_0=u+8v$ and evolves by $x_{k+1}=Ax_k$. The independent vectors satisfy $Au=u$ and $Av=-v/2$.",
    [
      "Find the states after one and two steps.",
      "Linearity gives $x_1=u-4v$.",
      "A second step gives $x_2=u+2v$.",
    ],
    [
      "Give a formula after $k$ steps and find the limit.",
      "The state is $u+8(-1/2)^k v$.",
      "The second coefficient tends to zero in magnitude, so the state tends to $u$.",
    ],
    [
      "How would the conclusion change if the second eigenvalue were $-1$?",
      "The second coefficient would alternate between 8 and −8.",
      "The sequence would alternate between two distinct states and have no limit.",
    ],
  ),
  problem(
    "eigen-sensor",
    ["eigen", 3],
    "A sensor matrix $A=\\begin{pmatrix}a&2\\\\1&1\\end{pmatrix}$ maps the vector $(2,1)^T$ to a scalar multiple of itself.",
    "The second coordinate determines the scale factor.",
    "A calibration matrix with rows $(a,2)$ and $(1,1)$ sends $(2,1)^T$ to a multiple of itself.",
    "A sensor uses $A=\\begin{pmatrix}a&2\\\\1&1\\end{pmatrix}$. A calibration test shows that $(2,1)^T$ is an eigenvector.",
    [
      "Determine the eigenvalue and $a$ from the two coordinates.",
      "The second coordinate gives $2+1=3$, so the eigenvalue is 3.",
      "The first gives $2a+2=6$, hence $a=2$.",
    ],
    [
      "Determine the image of $(1,-1)^T$. What does it tell you about invertibility?",
      "Both row products vanish, so the image is zero.",
      "A non-zero input lies in the kernel, so the matrix is singular.",
    ],
    [
      "Can the two vectors in this question form a diagonalising basis? Give the diagonal entries in that order.",
      "Their determinant is $-3$, so the vectors are independent.",
      "They give a diagonal matrix with entries 3 and 0 in that order.",
    ],
  ),
  problem(
    "map-window",
    ["maps", 20],
    "A clockwise outline encloses a rectangle 6 cm wide and 4 cm high. Apply a linear transformation of determinant $-3/2$.",
    "Compute the area of the original rectangle first.",
    "A drawing covers 24 square centimetres and undergoes a linear map of determinant $-3/2$. Its boundary is traced clockwise.",
    "A rectangular stamp measures 6 cm by 4 cm. A linear map of determinant $-3/2$ transforms its clockwise outline.",
    [
      "Find the area and orientation of the image.",
      "The area becomes $24(3/2)=36$ square centimetres.",
      "The negative determinant changes clockwise to anticlockwise.",
    ],
    [
      "A second linear map restores both original area and orientation. Determine its determinant.",
      "Restoring area requires a magnitude of $24/36=2/3$.",
      "The second reversal needs a negative sign, giving $-2/3$.",
    ],
    [
      "Must the combined map restore every point? Give a counterexample to any claim that it must.",
      "The product determinant is 1, which constrains area and orientation only.",
      "For example, the combined map could double one coordinate and halve the other.",
    ],
  ),
  problem(
    "map-mixer",
    ["maps", 4],
    "A mixer is silent at zero input and obeys $M(x,y)=x+|y|$ for real signals. The designer concludes that it is linear.",
    "Try a pair of signals whose second coordinates cancel.",
    "A device combines two real inputs as $M(x,y)=x+|y|$. An engineer checks the device at $(0,0)$ and reports that it is linear.",
    "An audio mixer produces $M(x,y)=x+|y|$ for two real input signals. Its designer claims that a zero output at silence establishes linearity.",
    [
      "Check the claim by comparing the responses to $(0,1)$ and $(0,-1)$.",
      "Both inputs produce 1.",
      "The second input is the negative of the first, so linearity would require output −1. The claim fails.",
    ],
    [
      "Use the same inputs to demonstrate a failure of additivity.",
      "Their sum is zero and produces output 0.",
      "Adding the separate outputs gives 2, which differs from 0.",
    ],
    [
      "Can any linear mixer agree with this one whenever $y$ is non-negative? Determine it and justify uniqueness.",
      "The responses to $(1,0)$ and $(0,1)$ are both 1 and determine a unique linear map.",
      "The map $L(x,y)=x+y$ agrees throughout the specified half-plane.",
    ],
  ),
];

export const biologyCases = [
  problem(
    "membrane-coupling",
    ["membrane", 20],
    "Each glucose molecule taken up against its concentration gradient enters with two sodium ions moving down their electrochemical gradient.",
    "Decide which solute moves down its electrochemical gradient.",
    "One transporter carries two sodium ions and one glucose molecule into a cell together. Sodium entry is energetically favourable and glucose enters against its concentration gradient.",
    "A cell takes up glucose against its concentration gradient by coupling each molecule to two sodium ions moving down their electrochemical gradient into the cell.",
    [
      "Classify this glucose uptake and explain what powers the uphill step.",
      "This is secondary active transport.",
      "The energy released by sodium entry drives glucose against its gradient.",
    ],
    [
      "If 30 glucose molecules enter this way, how many sodium-potassium pump cycles and ATP molecules are needed to export just the incoming sodium?",
      "Uptake brings in 60 sodium ions. Exporting three per cycle requires 20 cycles.",
      "Each cycle uses one ATP, so the pumps consume 20 ATP molecules.",
    ],
    [
      "The pumps stop while the sodium gradient is still present. Predict the immediate and longer-term effects on glucose uptake, assuming continued sodium entry.",
      "The remaining gradient can initially drive further uptake.",
      "As sodium accumulates inside, the driving force weakens and eventually cannot sustain uphill glucose transport.",
    ],
  ),
  problem(
    "membrane-tracer",
    ["membrane", 8],
    "In one second 84 oxygen molecules enter a vesicle and 60 leave through its pure lipid membrane. The solvent and temperature are the same on both sides.",
    "Net flux is a difference between two counts.",
    "Across a protein-free membrane, 84 oxygen molecules enter and 60 leave in one second. The membrane surrounds a vesicle. The two solutions have the same temperature and solvent.",
    "In one second, a membrane separating identical solvents at equal temperature admits 84 oxygen molecules into a vesicle and lets 60 out. The membrane contains only lipids.",
    [
      "Calculate the net and total numbers of crossings in that second.",
      "Net entry is $84-60=24$ molecules.",
      "The total number of crossings is $84+60=144$.",
    ],
    [
      "Assume these rates persist on average. Explain which side has the higher oxygen concentration and why no channel is needed.",
      "A net passive flux into the vesicle indicates a higher concentration outside.",
      "Oxygen is small and non-polar, so it passes through the lipid core.",
    ],
    [
      "At equilibrium the mean total remains 144 crossings per second. Predict both mean directional rates and explain why neither vanishes.",
      "Equal opposing rates imply 72 per second each way.",
      "Thermal motion continues even when net movement is zero.",
    ],
  ),
  problem(
    "lab-drift",
    ["lab", 9],
    "At 0, 30 and 60 seconds a reaction gives 5, 14 and 23 µmol of product. The corresponding enzyme-free readings are 2, 5 and 8 µmol.",
    "Calculate the slope of each trace before combining them.",
    "At 0, 30 and 60 seconds, the assay reads 5, 14 and 23 µmol. A matched tube without enzyme reads 2, 5 and 8 µmol.",
    "An assay gives product readings of 5, 14 and 23 µmol at 0, 30 and 60 seconds. An enzyme-free blank gives 2, 5 and 8 µmol at the same times.",
    [
      "Find the two slopes in µmol per minute and check whether each is constant over the measured intervals.",
      "The assay rises by 9 µmol per half-minute in both intervals, giving 18 µmol per minute.",
      "The blank rises by 3 µmol per half-minute both times, giving 6 µmol per minute.",
    ],
    [
      "A student subtracts the initial blank reading from every assay reading. What rate will they report, and what is the corrected rate?",
      "Subtracting a constant leaves the slope at 18 µmol per minute.",
      "Subtracting the blank slope gives 12 µmol per minute.",
    ],
    [
      "At 90 seconds the assay reads 29 µmol and the blank reads 11 µmol. Test whether the corrected rate has remained constant.",
      "The corrected amount rises from 15 to 18 µmol in half a minute.",
      "That is 6 µmol per minute, half the earlier rate.",
    ],
  ),
];
export const economicsCases = [
  problem(
    "demand-units",
    ["elasticity", 8],
    "A bakery charges RM 2 per bun and faces daily demand $Q=300-50P$ for price $P$ in ringgit. One ringgit equals 100 sen.",
    "Use the same quantity and price units throughout each calculation.",
    "At a bakery the daily demand for buns is $Q=300-50P$ where $P$ is in ringgit. An analyst uses sen instead, with 100 sen per ringgit.",
    "A bakery sells buns at RM 2 each. Daily demand is $Q=300-50P$, with $P$ measured in ringgit. There are 100 sen in one ringgit.",
    [
      "Calculate the point elasticity at RM 2 and classify demand.",
      "Quantity is $300-50(2)=200$ buns and the derivative is $-50$.",
      "Elasticity is $-50(2/200)=-0.5$, so demand is inelastic.",
    ],
    [
      "Write demand in terms of the price $s$ in sen and recompute elasticity at 200 sen.",
      "Using $P=s/100$ gives $Q=300-0.5s$.",
      "Elasticity is $-0.5(200/200)=-0.5$.",
    ],
    [
      "Explain why the numerical slope can change without changing the elasticity.",
      "Measuring in sen multiplies the numerical price by 100 and divides the derivative by 100.",
      "These factors cancel in the product of the derivative and price divided by quantity.",
    ],
  ),
  problem(
    "demand-linked",
    ["elasticity", 13],
    "An 8% increase in printer prices reduces cartridge purchases by 6% and service plan purchases by 2%, with other conditions unchanged.",
    "Use the price change of the product that became dearer.",
    "A printer supplier raises the price of printers by 8%. Cartridge demand falls by 6% and demand for maintenance plans falls by 2%, other things equal.",
    "When printer prices rise by 8%, the quantity demanded of cartridges falls by 6% and that of service plans falls by 2%. All other influences are held fixed.",
    [
      "Calculate both cross-price elasticities with respect to printer prices.",
      "For cartridges, $-6/8=-0.75$.",
      "For service plans, $-2/8=-0.25$.",
    ],
    [
      "Classify each relationship with printers. Which demand is more responsive in percentage terms and by what factor?",
      "Both negative values suggest complements to printers.",
      "Cartridge demand is three times as responsive because $0.75/0.25=3$.",
    ],
    [
      "Initially 200 cartridges and 1,000 plans were sold. Which product loses more unit sales? Explain why the ranking differs.",
      "Sales fall by 12 cartridges and 20 plans, so plans lose more units.",
      "The larger starting quantity of plans outweighs the smaller percentage response.",
    ],
  ),
  problem(
    "market-allocation",
    ["market", 13],
    "A theatre offers two seats for RM 20 each. A, B and C each want one and would pay up to RM 50, RM 35 and RM 25 respectively.",
    "Subtract the ticket price from each successful buyer’s valuation.",
    "Two concert seats sell at RM 20 each. The three buyers A, B and C value one seat each at RM 50, RM 35 and RM 25 respectively.",
    "A theatre has two seats left at RM 20 each. A would pay up to RM 50, B up to RM 35 and C up to RM 25. Each wants one seat.",
    [
      "If A and C get the seats, calculate each buyer’s surplus and the total.",
      "A gains RM 30 and C gains RM 5.",
      "B gains nothing, so total buyer surplus is RM 35.",
    ],
    [
      "Which allocation maximises buyer surplus and how much more does it create?",
      "Allocate seats to A and B, the two highest valuations. Their gains total RM 45.",
      "The gain over the initial allocation is RM 10.",
    ],
    [
      "Suppose C can resell a seat to B for RM 30 without fees. Calculate their individual gains from resale and the change in the theatre’s receipts.",
      "C gains RM 5 above the value of keeping the seat and B gains RM 5 above the resale price.",
      "The theatre still receives RM 40, since the resale payment passes between buyers.",
    ],
  ),
];
