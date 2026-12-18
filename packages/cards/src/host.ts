import type { appointmentPreparationCopy } from "./appointment-copy";

/** Values exchanged between the appointment view and its trusted browser adapter. */
export interface AppointmentView {
  proposalId: string;
  language?: "en" | "ru" | "he";
  expiresAt: string;
  approvalToken?: string;
  patientName?: string;
  retryConflict?: boolean;
  review: {
    doctor: string; clinic: string; specialization?: string;
    currentTime?: string; newTime?: string; endTime?: string; fromTime?: string; toTime?: string;
    oldDoctor?: string; oldClinic?: string;
    referralRequiredForFirstVisit?: boolean; preferClinicForMoles?: boolean;
  };
  calendar?: { prompt: string; file?: string };
}

interface CardState {
  proposalId: string;
  state: string;
  replacement?: { bookingProposalId: string; view: AppointmentView };
}

/** Deliver the initial view in start(), after the card has installed its handlers. */
export type ConnectAppointmentCard = (events: {
  render(view: AppointmentView): void;
  showPreparationStatus(status: keyof typeof appointmentPreparationCopy.en, language?: string): void;
  teardown(): void;
}) => {
  start(element: HTMLElement, ready: (canDownload: boolean) => void): Promise<void>;
  confirm(proposal: { proposalId: string; approvalToken: string }): Promise<{
    state?: string; error?: { code: string }; resumeId?: string; replacementCard?: AppointmentView;
  }>;
  savedState(): CardState | undefined;
  saveState(state: CardState): void;
  reportOutcome(state: string, text: string, resumeId?: string): Promise<unknown>;
  sendMessage(text: string): Promise<void>;
  downloadCalendar(text: string): Promise<void>;
};

export interface SignInView {
  state: "credentials" | "otp" | "working" | "complete" | "cancelled" | "expired" | "failed";
  error?: { code: string };
  flowId?: string;
  viewId?: string;
  hasSavedDetails?: boolean;
  savedProfileOnly?: boolean;
  resumeRequest?: boolean;
  requireResumeIntent?: boolean;
  resumeIntent?: { tool: string; args: Record<string, unknown> };
  language?: "en" | "ru" | "he";
}
export type ConnectSignInCard = (render: (view: SignInView, newRequest?: boolean) => void) => {
  start(element: HTMLElement): Promise<void>;
  resume?(text: string): Promise<void>;
  finish?(viewId?: string): void;
  act(input: {
    flowId: string;
    action: "credentials" | "saved" | "otp" | "cancel" | "forget" | "state";
    username?: string;
    mobilePhoneNumber?: string;
    code?: string;
  }): Promise<SignInView>;
};
