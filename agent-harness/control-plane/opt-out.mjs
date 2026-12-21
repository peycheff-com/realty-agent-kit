// Shared by the control plane and the deal-inbox worker, so a stop request means
// the same thing wherever it arrives. No Node APIs: the worker bundles this file.
export const OPT_OUT_RE = /\b(?:stop|unsubscribe|do not call|do not contact|opt[\s-]?out|remove me)\b|(?:стоп|отпис)/i;
