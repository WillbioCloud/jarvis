export interface VoiceLastUsedInfo {
  vaultId?: string;
  profileId: string;
  profileName: string;
  provider: string;
  providerLabel: string;
  model: string;
  voiceUsed: string;
  voiceLabel: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
  fallbackFromLabel?: string;
  timestamp: number;
}

export interface VoiceLastErrorInfo {
  profileName?: string;
  providerLabel?: string;
  model?: string;
  status?: number;
  message: string;
  fallbackAttempted?: boolean;
  timestamp: number;
}

export interface VoiceChoiceState {
  unavailable: boolean;
  availablePreset: boolean;
  allowPreset: boolean;
  lastUsed: VoiceLastUsedInfo | null;
  lastError: VoiceLastErrorInfo | null;
}

const initialState: VoiceChoiceState = {
  unavailable: false,
  availablePreset: false,
  allowPreset: false,
  lastUsed: null,
  lastError: null,
};

let state: VoiceChoiceState = { ...initialState };
const listeners = new Set<() => void>();

export const voiceChoice = {
  snapshot: (): VoiceChoiceState => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  update(change: Partial<VoiceChoiceState>) {
    state = { ...state, ...change };
    listeners.forEach((listener) => listener());
  },
  dismissError() {
    state = { ...state, unavailable: false, lastError: null };
    listeners.forEach((listener) => listener());
  },
  reset() {
    state = { ...initialState };
    listeners.forEach((listener) => listener());
  },
};
