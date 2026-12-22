import { exam, type Banks } from "./bank";
import { problem } from "./problems";
import { quiz } from "./quizzes";
import { columns, slide } from "./lesson";

export function generalTemplates(topic: string, sourceTitle: string): Banks {
  const ref = { topic: topic.trim() || "Critical reading" };
  const title = sourceTitle.trim() || ref.topic;
  const focus = "“" + ref.topic + "”";
  const reading =
    !sourceTitle.trim() || title === "the assigned text" ? "the reading" : "“" + title + "”";
  const examRef = { topic: title };
  return {
    exam: [
      exam(
        "ge1",
        examRef,
        "Pick a word or phrase from " +
          reading +
          " that could mean different things outside its passage.",
        "Use the surrounding passage to work out what it means.",
        "Easy",
        "Choose a word or phrase that helps explain one idea in " + reading + ".",
        "Pick one expression from " + reading + " and explain how the passage uses it.",
        [
          "Define the term in your own words.",
          "Gives a meaning that fits the passage.",
          "Identifies a detail that helps establish that meaning.",
        ],
        [
          "Give an example and explain why it fits.",
          "Presents a specific case.",
          "Links the case to the defining feature.",
        ],
        [
          "Give a borderline case and decide whether to include it.",
          "Identifies a feature whose status is unclear.",
          "Defends the decision using the definition.",
        ],
      ),
      exam(
        "ge2",
        examRef,
        "Choose a passage in " + reading + " that could support more than one interpretation.",
        "Look for a specific word or detail you can point to.",
        "Medium",
        "Choose a passage from " +
          reading +
          " and show how its details support your interpretation.",
        "Pick a passage from " + reading + " and explain what it suggests.",
        [
          "State your interpretation and identify a detail that supports it.",
          "States a plausible interpretation.",
          "Identifies relevant wording or a detail from the passage.",
        ],
        [
          "Explain why that detail supports your interpretation.",
          "Identifies a link between the detail and the interpretation.",
          "Explains why the link matters.",
        ],
        [
          "Suggest a second interpretation and explain what further detail would help you choose between them.",
          "Gives a plausible alternative interpretation.",
          "Describes a detail that would favour one reading over the other.",
        ],
      ),
      exam(
        "ge3",
        examRef,
        "Test an idea from " + reading + " on a new situation.",
        "Choose a familiar case and identify the feature it shares with the reading.",
        "Medium",
        "Apply one idea from " + reading + " to a new situation.",
        "Choose an idea from " + reading + " and apply it to a case of your own.",
        [
          "Introduce the case and state which idea applies.",
          "Describes the case concretely.",
          "Identifies a relevant idea from the reading.",
        ],
        [
          "Predict an outcome and justify it.",
          "Gives a specific prediction.",
          "Connects the prediction to a feature of the case.",
        ],
        [
          "Alter one condition so the prediction changes.",
          "Names the changed condition.",
          "Explains its effect on the prediction.",
        ],
      ),
      exam(
        "ge4",
        examRef,
        "Choose an idea from " + reading + " that would benefit from further explanation.",
        "Think of a question a reader might still have after reading the passage.",
        "Hard",
        "Choose a point in " + reading + " that a reader might want to know more about.",
        "Identify something a reader could investigate further after reading " + reading + ".",
        [
          "State what the text says and propose two ways to find out more.",
          "Summarises the relevant point accurately.",
          "Proposes two distinct ways to investigate it.",
        ],
        [
          "Choose the more useful approach and explain what it could tell you.",
          "Chooses an approach that addresses the question.",
          "Explains what it could reveal.",
        ],
        [
          "Describe evidence that would change your recommendation and explain why.",
          "Proposes a relevant observation.",
          "Explains why it would favour the other proposal under the chosen criterion.",
        ],
      ),
      problem(
        "ge5",
        examRef,
        "Prepare a glossary for " + reading + " that helps readers tell related terms apart.",
        "You can choose one expression in the text and supply a related one yourself.",
        "Write a glossary entry to help someone read " + reading + ".",
        "A classmate is preparing a glossary for " + reading + ".",
        [
          "Choose a term from the text and a related term a reader might confuse with it. Explain the difference.",
          "Selects two relevant terms with a genuine risk of confusion.",
          "Identifies the precise difference in meaning.",
        ],
        [
          "Show how substituting one for the other could change a conclusion.",
          "Constructs a sentence where the distinction matters.",
          "Explains the change in meaning after substitution.",
        ],
        [
          "Write a rule for choosing between the terms and apply it in a new sentence.",
          "States a usable decision criterion.",
          "Demonstrates the criterion on a fresh sentence.",
        ],
      ),
      problem(
        "ge6",
        examRef,
        "Choose a detail or claim in " + reading + " and plan how to check it.",
        "Look for a description or an idea you could compare with another source.",
        "Choose a point from " + reading + " that you could check against another source.",
        "An editor wants to check a detail or claim in " + reading + ".",
        [
          "State what you would check and explain how you would go about it.",
          "Identifies a specific detail or claim from the text.",
          "Proposes a check suited to the chosen point.",
        ],
        [
          "Explain why your check could give a misleading result.",
          "Identifies a limitation of the proposed check.",
          "Explains how it could affect the result.",
        ],
        [
          "Propose an independent check.",
          "Identifies an independent source or method.",
          "Specifies the comparison that would reveal a discrepancy.",
        ],
      ),
      problem(
        "ge7",
        examRef,
        "Imagine a decision someone could make after reading " + reading + ".",
        "Pick one detail from the text that matters to the decision.",
        "Use an idea from " + reading + " to help someone weigh a choice.",
        "Use one idea from " + reading + " to advise someone facing a choice you invent.",
        [
          "Describe the decision and set out two possible actions.",
          "States a decision with a clear objective.",
          "Provides two feasible alternatives.",
        ],
        [
          "Use the reading to recommend an action and explain what you give up by choosing it.",
          "Links a recommendation to a specific point in the text.",
          "Explains the cost of rejecting the other option.",
        ],
        [
          "What would you measure to judge success, and what would you compare it with?",
          "Defines an observable success measure.",
          "Specifies a meaningful benchmark.",
        ],
      ),
      problem(
        "ge8",
        examRef,
        "Choose an example from " + reading + " and test what can be inferred from it.",
        "Start with a detail about a person, event, place or idea.",
        "Imagine a reader using one detail from " + reading + " to make a general rule.",
        "Pick a detail from " + reading + " that someone could make into a rule.",
        [
          "Propose a general rule based on the detail and identify one assumption it would need.",
          "States a general rule that follows from the detail under the chosen assumption.",
          "Names an assumption the rule relies on.",
        ],
        [
          "Construct a counterexample by removing the assumption.",
          "Describes a case in which the assumption fails.",
          "Shows why the proposed conclusion no longer holds.",
        ],
        [
          "Rewrite the conclusion to address the objection.",
          "Adds a condition that excludes the counterexample.",
          "Preserves the cases the original evidence supports.",
        ],
      ),
    ],
    quiz: [
      quiz(
        "gq1",
        ref,
        "Easy",
        [
          "A case that meets all the criteria",
          "A list of pages where the word appears",
          "A quotation giving the original wording",
          "A list of words with a similar sound",
        ],
        "A case shows how the definition works when its conditions are met.",
        "Which would best illustrate a definition in “" + title + "”?",
        "Which choice best illustrates the meaning of a term in " + focus + " in use?",
        "Which choice provides an example of the term?",
        "Which option tests whether a definition can be applied beyond the wording in the reading?",
      ),
      quiz(
        "gq2",
        ref,
        "Medium",
        false,
        "An example shows a possibility. A universal claim needs justification across all relevant cases.",
        "A single favourable example from “" + title + "” proves that a claim holds in every case.",
        "A single favourable case always establishes a general rule about " + focus + ".",
        "One successful case guarantees every future case will succeed.",
        "One observation consistent with a rule is enough to show that it holds in every possible case.",
      ),
      quiz(
        "gq3",
        ref,
        "Easy",
        "counterexample",
        "A counterexample fits the stated conditions but contradicts the proposed universal rule.",
        "A case that disproves a universal claim about " + focus + " is called a ____ (one word).",
        "A single case contradicting a claim about every case is a ____ (one word).",
        "A case that proves an ‘always’ rule wrong is a ____ (one word starting with c).",
        "An instance satisfying every premise while violating a proposed conclusion is a ____ (one word).",
      ),
      quiz(
        "gq4",
        ref,
        "Medium",
        [
          "State the claim, locate a relevant passage and explain how the passage supports that claim.",
          ["claim", "evidence"],
        ],
        "A quotation needs a reason connecting it to the conclusion.",
        "How would you support an interpretation of “" + title + "”?",
        "How can evidence support a claim about " + focus + "?",
        "How would you use a quotation to support your reading of a passage?",
        "A peer disputes your reading of " +
          focus +
          ". How would you build an evidence-based response?",
      ),
    ],
    slides: [
      slide(
        "gs1",
        ref,
        "title",
        title,
        "Close reading",
        ["Predict what the opening passage will tell you. What would change your view?"],
        ["Predict the opening passage. What could change your mind?"],
        ["What do you expect the first passage to say? What would make you think again?"],
        "A prediction that all trains ran on time fails if one arrived late.",
        "Give students 30 seconds to write a prediction before opening the reading. Which observation would change their minds?",
        "How could you check a prediction you made from the title?",
        "Choose a passage that could contradict it and compare its wording with your prediction.",
      ),
      slide(
        "gs2",
        ref,
        "bullets",
        "What does the term include?",
        "Key terms",
        [
          "Choose one term from the reading.",
          "List the features that define it.",
          "Name a case that meets every condition.",
          "Change one detail until the case falls outside the definition.",
        ],
        [
          "Pick a term from the reading.",
          "List its defining features.",
          "Give a case meeting all conditions.",
          "Change one detail to break the definition.",
        ],
        [
          "Pick a word from the reading.",
          "What makes something count as that thing?",
          "Give an example that fits every rule.",
          "Change one thing so it no longer fits.",
        ],
        "A square passes the rectangle test because all four angles are right angles.",
        "Collect two definitions and ask which feature makes them different. Give pairs a minute to test both against the same case.",
        "What makes a borderline example more useful than an obvious one?",
        "Changing a single feature can reveal which condition decides whether the case fits.",
      ),
      columns(
        "gs3",
        ref,
        "How strong is the case?",
        "Reading evidence",
        {
          heading: "Claim",
          points: [
            "Propose an interpretation of one passage.",
            "Identify who or what it covers.",
            "Underline words such as ‘all’ or ‘some’.",
          ],
          short: [
            "Interpret one passage.",
            "Name who or what it covers.",
            "Underline words like ‘all’ or ‘some’.",
          ],
          plain: [
            "What do you think one passage means?",
            "Who or what does it describe?",
            "Draw a line under words like ‘all’ or ‘some’.",
          ],
        },
        {
          heading: "Support",
          points: [
            "Locate a reason in the reading.",
            "Explain how it supports the conclusion.",
            "Look for a case it leaves out.",
          ],
          short: [
            "Find a reason in the text.",
            "Link it to the conclusion.",
            "Find a case it misses.",
          ],
          plain: [
            "Find a reason the writer gives.",
            "How does it help make the writer’s point?",
            "Which case does the reason miss?",
          ],
        },
        "One late train shows some trains run late, not that all do.",
        "Underline the exact words that support each reading. Which claim reaches beyond those words?",
        "Which would weaken a claim about every case, one exception or one more success?",
        "One genuine exception defeats a universal claim.",
      ),
      slide(
        "gs4",
        ref,
        "callout",
        "Where does the idea apply?",
        "Transfer",
        [
          "Take an idea from the reading into a different setting.",
          "Which details change the outcome?",
        ],
        ["Apply an idea from the text elsewhere.", "What details affect the result?"],
        [
          "Try an idea from the reading somewhere new.",
          "What changes would give you a different result?",
        ],
        "A weekday timetable gives the wrong prediction if Sunday services run less often.",
        "Ask for a one-sentence prediction and a reason. Which assumption would students test first?",
        "What would you check before applying a conclusion to a new group?",
        "Check whether the conditions on which the conclusion depends still hold.",
      ),
    ],
  };
}
