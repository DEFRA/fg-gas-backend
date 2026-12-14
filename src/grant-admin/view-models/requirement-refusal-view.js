import { wordFieldErrors } from "./word-field-errors.js";

// A template that can no longer be added, as a refusal names it: its title,
// why, and what the subjects it already covers are called.
export const toNotAddableTemplateView = ({ title, reason, subjectNoun }) => ({
  title,
  reason,
  subjectNoun,
});

// A refused change as Grant Ops shows it: the refusal, its fields worded for
// the page drawn again, what saving the change again would say and save, and
// that page. With no page there is no form to show the fields on.
export const buildRequirementRefusalView = (refusal, page) => ({
  statusCode: refusal.statusCode,
  error: refusal.error,
  message: refusal.message,
  errorCode: refusal.errorCode,
  ...(refusal.fieldErrors &&
    page && {
      fieldErrors: wordFieldErrors(refusal.fieldErrors, page),
    }),
  ...(refusal.mergedValues !== undefined && {
    mergedText: refusal.mergedText,
    mergedValues: refusal.mergedValues,
  }),
  ...(refusal.title !== undefined && {
    template: toNotAddableTemplateView(refusal),
  }),
  ...(page && { page }),
});
