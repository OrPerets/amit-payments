export const feedbackStatuses = ["חדש", "בטיפול", "טופל"] as const;
export type FeedbackStatus = (typeof feedbackStatuses)[number];
export interface FeedbackNote {
  id: string;
  text: string;
  author: string;
  status: FeedbackStatus;
}
