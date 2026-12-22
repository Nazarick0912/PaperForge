import type {
  Difficulty,
  ExamPaper,
  ExamPart,
  ExamQuestion,
  ExamSubpart,
  PaperTable,
} from "../types";
import { daysAgo } from "./sources";

const session = {
  kind: "exam",
  status: "ready",
  institution: "Universiti Seri Kinta",
  school: "School of Computer Sciences",
  heading: "Second Semester Examination",
  session: "2025/2026 Academic Session",
} as const;

function leaf(id: string, stem: string, ...points: [number, string][]): ExamSubpart {
  const marks = points.reduce((total, [value]) => total + value, 0);
  return {
    id,
    stem,
    marks,
    answerLines: Math.max(3, Math.round(1.2 * marks)),
    marking: points.map(([marks, text], i) => ({ id: `${id}-m${i + 1}`, marks, text })),
  };
}

function part(id: string, stem: string, subparts: ExamSubpart[], sharedMarks = false): ExamPart {
  return {
    id,
    stem,
    marking: [],
    answerLines: 0,
    sharedMarks,
    marks: sharedMarks ? subparts.reduce((sum, item) => sum + item.marks, 0) : 0,
    subparts: sharedMarks ? subparts.map((item) => ({ ...item, marks: 0 })) : subparts,
  };
}

function question(
  id: string,
  topic: string,
  difficulty: Difficulty,
  parts: ExamPart[],
): ExamQuestion {
  return {
    id,
    topic,
    difficulty,
    parts,
    citations: [],
    stem: "",
    marks: 0,
    marking: [],
    answerLines: 0,
  };
}

const processes = question("os-final-q1", "Processes and memory allocation", "Medium", [
  part(
    "os-final-q1a",
    "",
    [
      leaf(
        "os-final-q1a-i",
        "Two students run the same compiler at the same time. Distinguish the program from the two processes, giving one example of state that may differ between them.",
        [1, "The program is the stored sequence of instructions."],
        [2, "Each execution is a separate process with its own address space."],
        [1, "The program counters may point to different instructions."],
      ),
      leaf(
        "os-final-q1a-ii",
        "One compiler issues a blocking read on a disk file. The data must be fetched from disk. Trace the process states from the call until the compiler resumes execution.",
        [1, "Running to blocked when the process must wait for the read."],
        [2, "Blocked to ready when the disk transfer completes and the kernel wakes the process."],
        [1, "Ready to running when the dispatcher gives it the CPU."],
      ),
    ],
    true,
  ),
  part(
    "os-final-q1b",
    "A system allocates contiguous regions of physical memory. The only free regions are three separate holes of 12 MiB, 8 MiB and 16 MiB. A process requests 24 MiB.",
    [
      leaf(
        "os-final-q1b-i",
        "Explain why the request fails. Name the form of fragmentation involved.",
        [1, "There are 36 MiB free in total."],
        [1, "The largest contiguous region is only 16 MiB."],
        [1, "This is external fragmentation."],
      ),
      leaf(
        "os-final-q1b-ii",
        "Assume that every occupied region can be relocated. Describe how compaction would satisfy the request and identify one cost of doing so.",
        [2, "Move the occupied regions together and update their address mappings."],
        [1, "Allocate 24 MiB from the resulting 36 MiB region."],
        [1, "Copying live data consumes memory bandwidth."],
      ),
    ],
  ),
  part(
    "os-final-q1c",
    "Match each description to one allocation method and explain the clue that identifies it. Use each method once: best fit, buddy system, first fit, next fit and worst fit.",
    [
      leaf("os-final-q1c-i", "The search resumes where the last allocation ended.", [
        2,
        "Next fit retains a search position between requests.",
      ]),
      leaf("os-final-q1c-ii", "The smallest adequate free region is selected.", [
        2,
        "Best fit minimises the unused remainder for this request.",
      ]),
      leaf("os-final-q1c-iii", "A block is repeatedly split into equal halves.", [
        2,
        "The buddy system splits a block into a pair of equal buddies.",
      ]),
      leaf("os-final-q1c-iv", "Take the first adequate hole from the head of the list.", [
        2,
        "First fit restarts at the head and stops at the first match.",
      ]),
      leaf("os-final-q1c-v", "The largest available region is selected.", [
        2,
        "Worst fit leaves the largest possible remainder.",
      ]),
    ],
    true,
  ),
]);

const scheduleTables: PaperTable[] = [
  {
    id: "os-final-q2-input",
    kind: "given",
    caption: "",
    labels: false,
    columns: ["Process", "Arrival time (ms)", "Burst time (ms)"],
    rows: [
      ["P1", "0", "9"],
      ["P2", "1", "4"],
      ["P3", "2", "2"],
      ["P4", "3", "3"],
      ["P5", "6", "3"],
    ],
  },
  {
    id: "os-final-q2-results",
    kind: "answer",
    caption: "Complete the table below.",
    labels: true,
    columns: ["Process", "SJF finish (ms)", "SJF wait (ms)", "SRTF finish (ms)", "SRTF wait (ms)"],
    rows: [
      ["P1", "9", "0", "21", "12"],
      ["P2", "21", "16", "7", "2"],
      ["P3", "11", "7", "4", "0"],
      ["P4", "14", "8", "10", "4"],
      ["P5", "17", "8", "13", "4"],
    ],
  },
];

const scheduling = question("os-final-q2", "CPU scheduling and deadlock", "Hard", [
  {
    ...part(
      "os-final-q2a",
      "Five processes each require a single CPU burst. Assume one CPU and zero context switch overhead. Include arrivals at the decision time and break ties in favour of the lower process number.",
      [
        leaf(
          "os-final-q2a-i",
          "Determine the finish time and total waiting time of each process under non-preemptive shortest job first (SJF) scheduling.",
          [5, "SJF runs P1, P3, P4, P5, P2. Award one mark per correct finish time."],
          [
            5,
            "Subtract arrival time and burst time from finish time. Award one mark per correct waiting time.",
          ],
        ),
        leaf(
          "os-final-q2a-ii",
          "Repeat the calculation for preemptive shortest remaining time first (SRTF) scheduling.",
          [5, "SRTF runs P1, P2, P3, P2, P4, P5, P1. Award one mark per correct finish time."],
          [
            5,
            "Include time spent waiting after preemption. Award one mark per correct waiting time.",
          ],
        ),
      ].map((item) => ({ ...item, answerLines: 0 })),
      true,
    ),
    tables: scheduleTables,
  },
  leaf(
    "os-final-q2b",
    "Job X holds the only scanner and waits for the only printer. Job Y holds the printer and waits for the scanner. Neither device can be taken away, and each job retains its device until both are acquired. Explain why the jobs cannot proceed and give a rule that prevents this deadlock.",
    [2, "Each job needs the exclusive device held by the other, forming a circular wait."],
    [1, "Neither job can release its device or have it reassigned while waiting."],
    [
      2,
      "Require both jobs to acquire the scanner before the printer. No job holding the printer can then be waiting for the scanner.",
    ],
  ),
]);

const storage = question("os-final-q3", "Disk scheduling and page replacement", "Hard", [
  part(
    "os-final-q3a",
    "A disk head is at cylinder 50. The pending requests, in arrival order, are 88, 14, 122, 37, 65, 9, 104. No further requests arrive. For each policy, show the service order and calculate total head movement in cylinders. Include the move from cylinder 50 and stop at the last request.",
    [
      leaf(
        "os-final-q3a-i",
        "First come, first served (FCFS).",
        [2, "Service order: 88, 14, 122, 37, 65, 9, 104."],
        [3, "38 + 74 + 108 + 85 + 28 + 56 + 95 = 484 cylinders."],
      ),
      leaf(
        "os-final-q3a-ii",
        "LOOK, moving towards higher cylinder numbers first.",
        [3, "Service order: 65, 88, 104, 122, 37, 14, 9."],
        [1, "Reverse at the highest pending request, 122."],
        [3, "15 + 23 + 16 + 18 + 85 + 23 + 5 = 185 cylinders."],
      ),
    ],
  ),
  part(
    "os-final-q3b",
    "A process references pages in this order: 2, 1, 4, 2, 5, 1, 2, 3, 5, 2, 1, 4. Start each run with three empty frames and count initial loads as faults. Number the references from 1. For each policy, list the positions of the faults, the pages evicted in order and the total number of faults.",
    [
      leaf(
        "os-final-q3b-i",
        "First in, first out (FIFO).",
        [3, "Fault positions: 1, 2, 3, 5, 7, 8, 11, 12."],
        [2, "Pages evicted: 2, 1, 4, 5, 2."],
        [1, "8 page faults."],
      ),
      leaf(
        "os-final-q3b-ii",
        "Least recently used (LRU). Explain why its first victim differs from that of FIFO.",
        [2, "Fault positions: 1, 2, 3, 5, 6, 8, 9, 11, 12."],
        [2, "Pages evicted: 1, 4, 5, 1, 3, 5."],
        [1, "9 page faults."],
        [
          2,
          "Reference 4 refreshes page 2, the oldest arrival. Page 1 now has the earliest last use.",
        ],
      ),
    ],
  ),
]);

const permissions: ExamQuestion = {
  ...question("os-final-q4", "File protection and access control", "Hard", [
    {
      ...leaf(
        "os-final-q4a",
        "Complete the access matrix with the minimum rights each role needs. Use R for read, W for read and modify, A for append without reading, and N for no access. Enter one code per cell.",
        [3, "The clerk changes the register and adds to the log without seeing the catalogue."],
        [3, "The curator reads the register, edits the catalogue and only appends to the log."],
        [3, "The auditor reads the catalogue and log but cannot see donor details."],
      ),
      answerLines: 0,
      tables: [
        {
          id: "os-final-q4-matrix",
          kind: "answer",
          caption: "",
          labels: true,
          columns: ["Role", "Register", "Catalogue", "Log"],
          rows: [
            ["Clerk", "W", "N", "A"],
            ["Curator", "R", "W", "A"],
            ["Auditor", "N", "R", "R"],
          ],
        },
      ],
    },
    leaf(
      "os-final-q4b",
      "The storage system supports only read and write permissions. Explain why giving clerks and curators write access to the log is unsafe. Design a service that enforces the required log permissions and records who made each entry.",
      [2, "Ordinary write access allows earlier entries to be altered or removed."],
      [2, "Give only the service write access to the log and retain read access for auditors."],
      [2, "Authenticate each caller and accept submissions only from clerks and curators."],
      [2, "Append one record per submission, taking the author from the authenticated session."],
    ),
    leaf(
      "os-final-q4c",
      "A curator becomes an auditor while a session is active. The system checks permissions only when a file is opened. Explain the risk posed by an open catalogue file and describe how to complete the role change safely. Give two checks of the result.",
      [2, "A writable handle opened as a curator still permits changes after the role update."],
      [2, "Suspend access and terminate the old sessions and processes to close their handles."],
      [2, "Remove the curator role, assign the auditor role and require a fresh login."],
      [2, "Check that the new session can read the catalogue and that a write attempt is denied."],
    ),
  ]),
  scenario: [
    {
      id: "os-final-q4-context",
      kind: "text",
      text: "Arkib Tasik Merah digitises donated photographs. Its register contains donor names and addresses. A separate catalogue identifies photographs by accession number and contains no donor details.",
    },
    {
      id: "os-final-q4-policy",
      kind: "text",
      text: "Each member of staff has one role. The archive keeps a change log for both files. Staff may perform only the duties listed below.",
    },
    { id: "os-final-q4-clerk", kind: "bullet", text: "Clerks look up and correct donor details." },
    {
      id: "os-final-q4-curator",
      kind: "bullet",
      text: "Curators consult the register and revise existing catalogue descriptions.",
    },
    {
      id: "os-final-q4-log",
      kind: "bullet",
      text: "Clerks and curators add a log entry for each change without viewing earlier entries.",
    },
    {
      id: "os-final-q4-auditor",
      kind: "bullet",
      text: "Auditors compare the catalogue with the change log.",
    },
  ],
};

export const osFinal: ExamPaper = {
  ...session,
  id: "os-final",
  title: "Operating Systems final examination",
  courseCode: "CST232",
  courseTitle: "Operating Systems",
  courseTitleMalay: "Sistem Pengendalian",
  sitting: "February 2026",
  assessment: "",
  sourceIds: [],
  createdAt: daysAgo(5),
  updatedAt: daysAgo(0.002),
  durationMinutes: 120,
  targetMarks: 100,
  format: {
    confidential: true,
    bilingual: false,
    markStyle: "fraction",
    answerSpace: "none",
    restartNumbering: false,
    candidateBox: false,
  },
  instructions: [
    { text: "Answer ALL FOUR (4) questions.", malay: "Jawab KESEMUA EMPAT (4) soalan." },
  ],
  sections: [
    {
      id: "os-final-a",
      kind: "structured",
      title: "Section A (Structured Questions)",
      instructions: "",
      questions: [processes, scheduling, storage, permissions],
    },
  ],
};

const accession: ExamQuestion = {
  ...question("forensics-test-a1", "Evidence handling", "Medium", [
    leaf(
      "forensics-test-a1a",
      "State four details to record at this handover so that another examiner can identify the item and trace the transfer. Explain the purpose of each.",
      [2, "Record the item number to link the package to the case file."],
      [2, "Record the seal number and condition to document the state on receipt."],
      [2, "Identify both parties and obtain signatures to establish who transferred custody."],
      [2, "Record the date, time and time zone to place the transfer in sequence."],
    ),
    leaf(
      "forensics-test-a1b",
      "The seal number differs from the one on the transfer form. Describe two actions to take before opening the package and justify each.",
      [
        2,
        "Photograph the intact seal and record the discrepancy to preserve the condition on arrival.",
      ],
      [
        2,
        "Secure the package and refer the mismatch to the case officer for reconciliation before relying on the item identity.",
      ],
    ),
  ]),
  group: "Part 1",
  scenario: [
    {
      id: "forensics-test-handover",
      kind: "text",
      text: "A university records office sends a sealed package containing a USB drive to the examination laboratory. A courier hands the package and a transfer form to the duty examiner.",
    },
  ],
};

const interpretation: ExamQuestion = {
  ...question("forensics-test-a2", "Timeline reconstruction", "Hard", [
    leaf(
      "forensics-test-a2a",
      "An export request appears in a server log at 02:14 UTC on 6 May. A workstation records a file creation at 10:17 Malaysian time (UTC+8) on the same date. Assuming accurate clocks, express both events in Malaysian time and determine the elapsed time. Show your working.",
      [2, "Add eight hours to 02:14 UTC to obtain 10:14 on 6 May."],
      [1, "The creation time remains 10:17 on 6 May."],
      [1, "10:17 less 10:14 gives an interval of three minutes."],
    ),
    leaf(
      "forensics-test-a2b",
      "Identify two independent records that could link the request to the file. For each, state what you would compare and how a match would strengthen the link.",
      [
        3,
        "Compare the export job record for the request with the file contents. Matching unique report identifiers link the file to the requested report.",
      ],
      [
        3,
        "Compare a browser download entry with the request URL and local file path. A matching entry connects the source to the saved destination.",
      ],
    ),
    leaf(
      "forensics-test-a2c",
      "Using only the two original timestamps, write a conclusion suitable for a report. Address event order, causation and attribution.",
      [1, "The export request precedes file creation by three minutes, assuming accurate clocks."],
      [1, "Timing alone cannot establish that the request produced this file."],
      [1, "Neither timestamp identifies the person responsible."],
    ),
  ]),
  group: "Part 2",
};

function mcq(
  number: number,
  topic: string,
  difficulty: Difficulty,
  stem: string,
  answers: [string, string, string, string],
  key: "a" | "b" | "c" | "d",
  reason: string,
  tables?: PaperTable[],
): ExamQuestion {
  const id = "forensics-test-b" + number;
  return {
    ...leaf(id, stem, [1, reason]),
    topic,
    difficulty,
    answerLines: 0,
    parts: [],
    citations: [],
    objective: {
      choices: answers.map((text, i) => ({ id: id + "-" + "abcd"[i], text })),
      correctId: id + "-" + key,
    },
    tables,
  };
}

const objective = [
  mcq(
    1,
    "Acquisition scope",
    "Medium",
    "An examiner needs the contents of unallocated clusters on a memory card. Which acquisition is appropriate?",
    [
      "A recursive copy of the mounted directories",
      "A backup of files with their original timestamps",
      "A sector image of the entire addressable card",
      "An export of the current file allocation table",
    ],
    "c",
    "A sector image includes addressable clusters outside the allocated files.",
  ),
  mcq(
    2,
    "Write protection",
    "Easy",
    "What is the primary purpose of a hardware write blocker during disk acquisition?",
    [
      "Preventing host writes from reaching the source disk",
      "Preventing read errors from interrupting the acquisition",
      "Preventing duplicate sectors from entering the image",
      "Preventing changes to the completed image file",
    ],
    "a",
    "A write blocker intercepts write requests directed at the source device.",
  ),
  mcq(
    3,
    "File systems",
    "Medium",
    "Which description identifies file slack in a file system that allocates whole clusters to a single file?",
    [
      "Space occupied by a deleted directory entry",
      "Free clusters between two extents of a file",
      "Sectors reserved for the volume boot record",
      "Space past the logical end in the final allocated cluster",
    ],
    "d",
    "The final cluster may extend beyond the last byte of the file.",
  ),
  mcq(
    4,
    "Volatile evidence",
    "Easy",
    "Which item is most likely to be lost on power failure if no persistent record exists?",
    [
      "The owner field of a saved document",
      "The contents of an unsaved memory buffer",
      "The directory entry of an archived report",
      "The partition layout of a removable disk",
    ],
    "b",
    "An unsaved buffer held only in volatile memory depends on power.",
  ),
  mcq(
    5,
    "Timeline evidence",
    "Medium",
    "A file has a creation time later than its last modification time. Which operation could produce this reversal from initially ordered timestamps?",
    [
      "Editing the file after creating it on that volume",
      "Copying the file while preserving its modification time",
      "Reading the file without changing its contents",
      "Renaming the file while retaining both timestamps",
    ],
    "b",
    "A copy can acquire a new creation time while retaining the earlier modification time.",
  ),
  mcq(
    6,
    "Recovery",
    "Medium",
    "An examiner recovers a photograph by carving its byte stream without any directory records. Which detail normally requires a separate source?",
    [
      "The pixel dimensions in the image header",
      "The camera make in the embedded metadata",
      "The encoding method in the image header",
      "The original directory path on the volume",
    ],
    "d",
    "The directory hierarchy ordinarily comes from file system records outside the byte stream.",
  ),
  mcq(
    7,
    "Device correlation",
    "Hard",
    "A workstation recorded the following removable volumes. Which conclusion is supported by these entries alone?",
    [
      "The same drive letter was assigned to different volume serial numbers.",
      "The same physical device was reformatted between the two entries.",
      "Two different users mounted volumes with the same label.",
      "The same set of files was present on both recorded volumes.",
    ],
    "a",
    "The letter recurs with distinct serial numbers. Neither the physical device nor its contents are established.",
    [
      {
        id: "forensics-test-volumes",
        kind: "given",
        caption: "",
        labels: false,
        columns: ["Date", "Drive", "Label", "Volume serial"],
        rows: [
          ["4 May", "E:", "ARCHIVE", "71B2-44C1"],
          ["6 May", "E:", "ARCHIVE", "983A-012D"],
        ],
      },
    ],
  ),
  mcq(
    8,
    "Image verification",
    "Medium",
    "An examiner compares the source and its acquired image byte for byte across the same readable sector range. What does a complete match establish?",
    [
      "The source was unchanged before collection.",
      "The source clock was accurate during imaging.",
      "The compared bytes agree over the specified range.",
      "The acquisition included every hidden device area.",
    ],
    "c",
    "The comparison establishes agreement only for the bytes examined.",
  ),
  mcq(
    9,
    "Browser artefacts",
    "Hard",
    "A cached image from a news site is found in a browser profile. Why is this weak evidence that the user deliberately opened the image?",
    [
      "The cache entry may use the browser’s local time zone.",
      "The cache may retain the original image dimensions.",
      "The browser may have assigned a temporary filename.",
      "The browser may have fetched an embedded image automatically.",
    ],
    "d",
    "A page can trigger an image request without a separate action by the user.",
  ),
  mcq(
    10,
    "Clock correction",
    "Medium",
    "At collection, a recorder reads 14:06 while a reference clock reads 14:00 in the same time zone. Assuming a constant offset, what reference time corresponds to a recorder entry of 13:52?",
    ["13:58", "14:06", "13:46", "13:52"],
    "c",
    "The recorder is six minutes ahead, so subtract six minutes from 13:52.",
  ),
  mcq(
    11,
    "Email evidence",
    "Medium",
    "Which field added by the receiving mail gateway most directly records the network peer from which it accepted a message?",
    [
      "The displayed sender in From",
      "The peer address in Received",
      "The return address in Reply-To",
      "The host name in Message-ID",
    ],
    "b",
    "The receiving gateway records the immediate sending peer in its own Received field.",
  ),
  mcq(
    12,
    "Acquisition errors",
    "Medium",
    "An imaging tool substitutes zeros for unreadable sectors. Which record best distinguishes those substitutions from genuine zero-filled sectors?",
    [
      "An acquisition log listing the affected sector ranges",
      "A summary of the number of zero bytes in the image",
      "A report listing the free space on the source volume",
      "An inventory of files that contain runs of zero bytes",
    ],
    "a",
    "The error log locates the exact ranges for which the tool inserted replacement bytes.",
  ),
  mcq(
    13,
    "Tool validation",
    "Hard",
    "Which test most directly measures whether a parser correctly decodes a newly introduced timestamp field?",
    [
      "Repeat the extraction with the same parser settings.",
      "Compare the number of records across two exports.",
      "Compare decoded values with independently known event times.",
      "Check the output against the order of the source records.",
    ],
    "c",
    "Known event times supply an independent expected value for each decoded field.",
  ),
  mcq(
    14,
    "Reporting",
    "Medium",
    "An audit log associates a deletion with an account shared by four technicians. Which statement is justified by that entry alone?",
    [
      "The log attributes the deletion to the shared account.",
      "The technician on duty personally deleted the file.",
      "The account owner approved the deletion in advance.",
      "The deletion was initiated at the local keyboard.",
    ],
    "a",
    "An account identifier alone cannot distinguish the people using that account.",
  ),
  mcq(
    15,
    "Evidence preservation",
    "Hard",
    "A database uses a separate write-ahead log. Why should an examiner preserve that log with the main database from the same snapshot?",
    [
      "It records the physical sector address of each database file.",
      "It may contain committed changes absent from the main file.",
      "It provides a complete list of users who read each record.",
      "It supplies the operating system creation time of each table.",
    ],
    "b",
    "Committed changes can remain in the log until a checkpoint copies them to the main file.",
  ),
];

export const forensicsTest: ExamPaper = {
  ...session,
  id: "forensics-test",
  title: "Digital Forensics test 2",
  courseCode: "CDS523",
  courseTitle: "Digital Forensics",
  courseTitleMalay: "Forensik Digital",
  sitting: "May 2026",
  assessment: "TEST 2 (10%)",
  sourceIds: [],
  createdAt: daysAgo(3),
  updatedAt: daysAgo(0.005),
  durationMinutes: 60,
  targetMarks: 40,
  format: {
    confidential: false,
    bilingual: true,
    markStyle: "marks",
    answerSpace: "medium",
    restartNumbering: true,
    candidateBox: true,
  },
  instructions: [
    { text: "Answer ALL questions.", malay: "Jawab SEMUA soalan." },
    {
      text: "Write your answers in the spaces provided.",
      malay: "Tulis jawapan anda dalam ruang yang disediakan.",
    },
  ],
  sections: [
    {
      id: "forensics-test-a",
      kind: "structured",
      title: "Section A (Structured Questions)",
      instructions: "",
      questions: [accession, interpretation],
    },
    {
      id: "forensics-test-b",
      kind: "objective",
      title: "Section B (Objective Questions)",
      instructions: "Circle the letter of the best answer for each question.",
      questions: objective,
    },
  ],
};
