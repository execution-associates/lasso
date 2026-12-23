// Google's Decisions API: the same questions and answers as System One's, in
// another envelope. The state is `input`, a yes-or-no's criteria have names of
// their own, and the key goes in its own header.
import { DecisionError, type Question, record, tokens, type Wire } from "./model.ts"

const asked = (question: Question) =>
  question.type !== "noul"
    ? question
    : {
        type: "noul",
        instructions: question.instructions,
        ...(question.criteria === undefined
          ? {}
          : {
              criteria: {
                ...(question.criteria.true === undefined
                  ? {}
                  : { true_description: question.criteria.true }),
                ...(question.criteria.false === undefined
                  ? {}
                  : { false_description: question.criteria.false }),
              },
            }),
      }

export const google: Wire = {
  request: (model, key, state, questions) => ({
    url: "https://generativelanguage.googleapis.com/v1beta/decisions",
    headers: { "x-goog-api-key": key },
    body: {
      model: model.model,
      input: typeof state === "string" ? state : JSON.stringify(state),
      questions: Object.fromEntries(
        Object.entries(questions).map(([id, question]) => [id, asked(question)]),
      ),
    },
  }),
  answer(body) {
    const { answers, usage } = record(body)
    if (typeof answers !== "object" || answers === null)
      throw new DecisionError("it answered without answers")
    return {
      answers: record(answers),
      input_tokens: tokens(record(usage).total_input_tokens),
    }
  },
}
