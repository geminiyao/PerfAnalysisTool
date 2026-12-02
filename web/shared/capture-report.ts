export interface CaptureReport {
  id: string;
  captureId: string;
  scene: string;
  title: string;
  variant: string;
  round: number;
  device: string;
  build: string;
  date: string;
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
