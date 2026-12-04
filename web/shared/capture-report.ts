export interface CaptureReport {
  id: string;
  captureId: string;
  rawHash: string;
  hasCpuFrequency?: boolean;
  scene: string;
  title: string;
  variant: string;
  round: number;
  device: string;
  build: string;
  date: string;
  capturedAt?: string;
  preCaptureScreenshotAt?: string;
  importedAt?: string;
  importedAtEstimated?: boolean;
  targetFps: number;
  route: Record<string, unknown> | null;
  metrics: Record<string, number | null>;
  modules: Record<string, Record<string, number>>;
}

export interface CapturePaths {
  names: string[];
  parents: [number, number][];
  threads: string[];
  rows: [number, number, number][][];
}
