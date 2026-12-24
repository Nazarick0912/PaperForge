// These describe what the code does. When storage or provider behaviour changes, update the text and the date in PolicyPage.tsx.
export const terms = {
  title: "Terms of Use",
  introduction:
    "PaperForge helps educators turn course materials into exams, quizzes and slide decks. You can edit assessments, preview them and export files for teaching. You decide what is suitable to share with learners.",
  sections: [
    {
      id: "acceptable-use",
      heading: "Acceptable use",
      paragraphs: [
        "Use PaperForge for authorised educational work. Follow your institution’s rules on academic integrity, assessment security and the use of AI. Do not use the workspace to distribute restricted papers or answer keys, impersonate someone, bypass access controls or disrupt the service.",
      ],
    },
    {
      id: "account",
      heading: "Your account",
      paragraphs: [
        "Use your own account, keep your password private and sign out on shared computers. Save your work first. If you suspect someone else has used your account, tell the administrator of your installation. Use development test accounts only with sample material.",
      ],
    },
    {
      id: "materials",
      heading: "Course materials and permissions",
      paragraphs: [
        "Only upload notes, past papers, images and other materials you own or have permission to use. Check that your permission covers copying, extraction, adaptation and any processing by an AI provider. Permission to teach from a paper may not cover sending it to an external service.",
        "Remove unnecessary personal information and confidential content before uploading. Check scanned pages, diagrams and speaker notes as well as the main text.",
      ],
    },
    {
      id: "rights",
      heading: "Rights in sources and outputs",
      paragraphs: [
        "Uploading a file does not transfer ownership to PaperForge. Respect the rights of authors, publishers and institutions when using their work. A generated question or slide may reproduce parts of a source or resemble existing material.",
        "Before reusing or distributing an export, check the applicable licences, attribution requirements, institutional rules and provider terms. PaperForge makes no promise of originality or exclusive rights in generated content.",
      ],
    },
    {
      id: "review",
      heading: "Educator review",
      paragraphs: [
        "Treat all generated work as a draft. Extraction can miss a formula or misread a table. AI can invent facts, introduce bias or suggest a convincing but incorrect answer. Local mock generation can produce sample wording that does not assess your intended topic.",
        "Check the exam blueprint, question wording, marks, answer keys and rubrics against the original material. Try each quiz and verify its explanations. Review slide text, figures and notes for accuracy and accessibility.",
        "You are responsible for the version you use. Inspect the exported file, check page breaks and equations, and keep marking schemes and quiz answer data separate from learner copies.",
      ],
    },
    {
      id: "availability",
      heading: "Availability and limits",
      paragraphs: [
        "PaperForge needs its local server to be running. File limits, unsupported layouts, unavailable models, network interruptions or provider quotas can prevent extraction, generation or export. Save edits regularly and keep approved copies of important work.",
      ],
    },
    {
      id: "changes",
      heading: "Changes and questions",
      paragraphs: [
        "The project team may revise these terms as features and deployment arrangements change. Check the date above when you return. For questions about permitted use, ask the person responsible for your PaperForge installation.",
      ],
    },
  ],
};

export const privacy = {
  title: "Privacy Policy",
  introduction:
    "PaperForge stores your workspace on the computer running its server. Some features can send course content to a model server elsewhere. Check which services your administrator has enabled before using sensitive material.",
  sections: [
    {
      id: "accounts",
      heading: "Accounts and sign-in",
      paragraphs: [
        "PaperForge uses your display name, email address and password to create and authenticate a local account. It records an account ID, role, enabled or disabled status, and creation and update dates. Passwords are stored as scrypt hashes with a separate random salt for each password.",
        "Signing in sets an HttpOnly, SameSite=Lax session cookie. The server stores a hash of the session token, the account ID and session dates. Sessions expire after seven days. Signing out revokes the current session.",
      ],
    },
    {
      id: "workspace",
      heading: "Sources and saved work",
      paragraphs: [
        "To organise courses and build a searchable source library, PaperForge keeps course details, uploaded PDF, DOCX and PPTX files, filenames, titles and categories. Extraction can store text, tables, equations, images, page or slide references and warnings about missing or uncertain content.",
        "To reopen, edit and export your work, PaperForge saves exam blueprints, exam and quiz drafts, answers, marking guidance, slide decks and notes. Records may include generation settings, source references, review status and timestamps.",
      ],
    },
    {
      id: "local",
      heading: "Local and offline processing",
      paragraphs: [
        "The local server can extract document content, derive an exam blueprint offline, save edits and prepare exports without an internet connection. The default generation mode uses local mock responses. Live model services are disabled by default and depend on the installation’s settings.",
        "Offline work still requires the PaperForge server. The connection indicator shows whether the app can reach that server. It does not tell you where an AI model runs.",
      ],
    },
    {
      id: "providers",
      heading: "Optional AI services",
      paragraphs: [
        "An administrator can configure an OpenAI-compatible server for exam, quiz, blueprint and slide tasks. It may run locally or be hosted by another organisation. Google Gemini is an optional service for authorised exam generation and blueprint extraction. The standard server does not enable Gemini for quiz or slide generation.",
        "A generation or rewrite request can send source text, the text and structure of a past paper, a confirmed blueprint, titles, settings, your instructions and relevant draft content. Rewriting a question sends the whole question, including its answers and marking guidance. A selection can include a whole source. A remote service receives this material even if you originally imported the document locally.",
        "If you select “Read figures and scanned pages” during upload, PaperForge can send full PDF pages, cropped regions and nearby text, or embedded Office images, to the configured AI service. When the same compatible service handles visual reading and generation, PaperForge can also send text from across the document to create an overview. Leave the option unchecked to process the upload locally.",
        "Ask your administrator which provider receives requests and check its rules for retention, reuse and model training before proceeding.",
      ],
    },
    {
      id: "storage",
      heading: "Storage and access",
      paragraphs: [
        "PaperForge uses a local SQLite database for accounts and workspace records. It keeps original uploads and extracted visual files outside the public web directory. The server listens on the local computer and checks sessions and record ownership for workspace access.",
        "Administrators can manage accounts and view diagnostics and content counts. The same ownership checks apply to their workspace. Someone with access to the underlying computer or its files may still be able to read stored data.",
        "Your browser can keep unsaved edits, pending rewrites, form progress, quiz previews and view settings in the tab’s session storage. Signing out discards unsaved editor changes and pending rewrites in that tab.",
        "Some items stay in the tab after you sign out. They include quiz previews with their questions and correct answers, unsaved blueprint reviews and new slide decks you have not saved. On a shared computer, close the tab after signing out. Browsing history and downloaded files can also remain on the device.",
      ],
    },
    {
      id: "diagnostics",
      heading: "Diagnostics and usage records",
      paragraphs: [
        "The app checks server availability. Server logs can include errors, request methods and paths containing record IDs. For metered AI operations, PaperForge records details such as job and model identifiers, times, outcomes, token counts and costs to track spending and resolve failures. The web app has no built-in third-party visitor analytics.",
      ],
    },
    {
      id: "deletion",
      heading: "Retention and deletion",
      paragraphs: [
        "Saved work and uploads have no automatic expiry. Use the delete action in the exam, quiz or slide list to remove eligible drafts. PaperForge blocks deletion of exams linked to a protected record of how they were generated.",
        "You can remove uploads from the Source Library unless saved work, a blueprint or an AI accounting record depends on them. Files shared by multiple source records are also protected.",
        "Ask an administrator to delete your account. Disabling it ends access but keeps the content. Deletion removes the account, sessions and associated workspace records and attempts to remove private files. File cleanup can fail. AI accounting entries remain, with links to finalised source records cleared.",
        "Deleting records in PaperForge does not recall exports or requests already sent to a provider. Manage downloaded copies and browser site data separately. Ask your administrator about log retention and any backups for your installation.",
      ],
    },
    {
      id: "changes",
      heading: "Policy changes and questions",
      paragraphs: [
        "The project team may update this policy when storage, processing or providers change. Check the date above for revisions. Direct privacy questions and account requests to the administrator of your installation.",
      ],
    },
  ],
};
