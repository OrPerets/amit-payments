export class AnalysisError extends Error {
  constructor(
    message: string,
    readonly status = 422,
  ) {
    super(message);
  }
}

// Only an explicit output-token limit is eligible for document/batch subdivision.
export class OutputLimitError extends AnalysisError {
  constructor() {
    super(
      "הניתוח הגיע למגבלת אורך הפלט גם לאחר החלוקה. נסו לבחור תקופה קצרה יותר או להעלות טבלה במקום PDF.",
    );
    this.name = "OutputLimitError";
  }
}

// Source material and SDK exceptions can contain confidential data.
export function publicError(error: unknown): string {
  if (error instanceof AnalysisError) return error.message;
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? error.status
      : null;
  if (status === 401 || status === 403 || status === 404) {
    return "אין גישה למודל שהוגדר. מנהל המערכת יכול לבדוק את מפתח OpenAI ואת הרשאות המודל.";
  }
  if (status === 429)
    return "מגבלת השימוש של OpenAI הופעלה. יש לבדוק את המכסה או לנסות שוב מאוחר יותר.";
  if (status === 400)
    return "השירות לא הצליח לעבד את הקלט במודל שנבחר. יש לבדוק את הגדרות המודל או לנסות מסמך קצר יותר.";
  return "הניתוח לא הושלם. אפשר לנסות שוב או לבדוק את הגדרות השירות.";
}
