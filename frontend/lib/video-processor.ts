import { ImageSegmenter, FilesetResolver } from '@mediapipe/tasks-vision';

export type VirtualBackgroundMode = 'none' | 'blur' | 'image';
export type VideoProcessorPipelineMode = 'webcodecs' | 'canvas';

let globalSegmenter: ImageSegmenter | null = null;
let globalVision: any = null;
let isInitializingModel = false;
let modelInitPromise: Promise<void> | null = null;

function capDimensionsTo720p(rawWidth: number, rawHeight: number): { width: number; height: number } {
  let targetWidth = rawWidth;
  let targetHeight = rawHeight;
  if (targetWidth > 1280 || targetHeight > 720) {
    const scale = Math.min(1280 / targetWidth, 720 / targetHeight);
    targetWidth = Math.round(targetWidth * scale);
    targetHeight = Math.round(targetHeight * scale);
  }
  return { width: targetWidth, height: targetHeight };
}

export class VideoProcessor {
  private mode: VirtualBackgroundMode = 'none';
  private imageUrl: string | null = null;
  private backgroundImage: HTMLImageElement | null = null;

  private segmenter: ImageSegmenter | null = null;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  // Source canvas used in WebCodecs mode so MediaPipe receives a standard HTMLCanvasElement
  private sourceCanvas?: HTMLCanvasElement;
  private sourceCtx?: CanvasRenderingContext2D;

  private maskCanvas?: HTMLCanvasElement;
  private maskCtx?: CanvasRenderingContext2D;
  private maskImageData?: ImageData;

  private blurCanvas?: HTMLCanvasElement;
  private blurCtx?: CanvasRenderingContext2D;

  private rawStream: MediaStream | null = null;
  private processedStream: MediaStream | null = null;
  private videoElement: HTMLVideoElement;
  private animationFrameId: number = 0;
  private backgroundTimerId: any = null;
  private backgroundWorker: Worker | null = null;
  private backgroundWorkerUrl: string | null = null;
  private isProcessing: boolean = false;
  private isFrameInFlight: boolean = false;
  private pipelineMode: VideoProcessorPipelineMode = 'canvas';

  // WebCodecs pipeline handles (Chromium)
  private trackProcessor: any = null;
  private trackGenerator: any = null;
  private webCodecsReader: any = null;
  private webCodecsWriter: any = null;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 640;
    this.canvas.height = 480;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;

    this.videoElement = document.createElement('video');
    this.videoElement.autoplay = true;
    this.videoElement.playsInline = true;
    this.videoElement.muted = true;

    this.initModel();
  }

  public getPipelineMode(): VideoProcessorPipelineMode {
    return this.pipelineMode;
  }

  private supportsWebCodecsPipeline(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof (window as any).MediaStreamTrackProcessor === 'function' &&
      typeof (window as any).MediaStreamTrackGenerator === 'function' &&
      typeof (window as any).VideoFrame === 'function'
    );
  }

  private async initModel() {
    if (globalSegmenter) {
      this.segmenter = globalSegmenter;
      return;
    }

    if (isInitializingModel && modelInitPromise) {
      await modelInitPromise;
      this.segmenter = globalSegmenter;
      return;
    }

    isInitializingModel = true;
    modelInitPromise = (async () => {
      try {
        globalVision = await FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm"
        );
        globalSegmenter = await ImageSegmenter.createFromOptions(globalVision, {
          baseOptions: {
            modelAssetPath: "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite",
            delegate: "GPU"
          },
          runningMode: "VIDEO",
          outputCategoryMask: true,
          outputConfidenceMasks: false
        });
        console.log("[VideoProcessor] Canvas 2D MediaPipe Engine Initialized Globally");
      } catch (e) {
        console.error("[VideoProcessor] Failed to initialize MediaPipe model:", e);
      } finally {
        isInitializingModel = false;
      }
    })();

    await modelInitPromise;
    this.segmenter = globalSegmenter;
  }

  public setMode(mode: VirtualBackgroundMode, imageUrl?: string) {
    this.mode = mode;
    this.imageUrl = imageUrl || null;

    if (mode === 'image' && imageUrl) {
      const img = new Image();
      img.onload = () => {
        this.backgroundImage = img;
      };
      img.src = imageUrl;
    } else {
      this.backgroundImage = null;
    }
  }

  public getMode() {
    return this.mode;
  }

  public startProcessing(rawStream: MediaStream): MediaStream {
    if (this.rawStream === rawStream && this.processedStream) {
      return this.processedStream;
    }

    this.rawStream = rawStream;

    // Fix aspect ratio distortion: set canvas size from stream settings BEFORE creating output stream
    const track = rawStream.getVideoTracks()[0];
    if (track) {
      const settings = typeof track.getSettings === 'function' ? track.getSettings() : (track as any)._settings || {};
      if (settings.width && settings.height) {
        const { width, height } = capDimensionsTo720p(settings.width, settings.height);
        this.canvas.width = width;
        this.canvas.height = height;
      }
    }

    // ── Path 1: Chromium push-driven WebCodecs pipeline (MediaStreamTrackProcessor + MediaStreamTrackGenerator)
    // Eliminates detached <video>, requestAnimationFrame, and main-thread setTimeout throttling in background tabs.
    if (track && this.supportsWebCodecsPipeline()) {
      try {
        this.pipelineMode = 'webcodecs';
        this.trackProcessor = new (window as any).MediaStreamTrackProcessor({ track });
        this.trackGenerator = new (window as any).MediaStreamTrackGenerator({ kind: 'video' });
        this.processedStream = new MediaStream([this.trackGenerator]);

        if (rawStream && typeof rawStream.getAudioTracks === 'function') {
          rawStream.getAudioTracks().forEach((audioTrack) => {
            this.processedStream?.addTrack(audioTrack);
          });
        }

        this.isProcessing = true;
        void this.runWebCodecsLoop();
        return this.processedStream;
      } catch (err) {
        console.warn('[VideoProcessor] WebCodecs pipeline failed to initialize, falling back to Canvas pipeline:', err);
        this.cleanupWebCodecsHandles();
      }
    }

    // ── Path 2: Safari / Firefox fallback (Canvas.captureStream + Web Worker ticker when tab is hidden)
    this.pipelineMode = 'canvas';
    this.videoElement.srcObject = rawStream;
    this.videoElement.play();

    const processedVideoTrack = this.canvas.captureStream(30).getVideoTracks()[0];
    this.processedStream = new MediaStream([processedVideoTrack]);

    // Pass through audio tracks
    if (rawStream && typeof rawStream.getAudioTracks === 'function') {
      rawStream.getAudioTracks().forEach((audioTrack) => {
        this.processedStream?.addTrack(audioTrack);
      });
    }

    this.isProcessing = true;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.scheduleNextFrame();

    return this.processedStream;
  }

  private async runWebCodecsLoop() {
    if (!this.trackProcessor || !this.trackGenerator) return;

    const reader = this.trackProcessor.readable.getReader();
    const writer = this.trackGenerator.writable.getWriter();
    this.webCodecsReader = reader;
    this.webCodecsWriter = writer;

    try {
      while (this.isProcessing) {
        const { value: frame, done } = await reader.read();
        if (done || !frame) break;

        if (!this.isProcessing) {
          try { frame.close(); } catch (_) {}
          break;
        }

        let outFrame: any = null;
        try {
          const rawW = frame.displayWidth || frame.codedWidth || this.canvas.width;
          const rawH = frame.displayHeight || frame.codedHeight || this.canvas.height;
          if (rawW > 0 && rawH > 0) {
            const { width: targetW, height: targetH } = capDimensionsTo720p(rawW, rawH);
            if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
              this.canvas.width = targetW;
              this.canvas.height = targetH;
            }
          }

          const { width, height } = this.canvas;

          if (this.mode === 'none' || !this.segmenter) {
            this.ctx.drawImage(frame, 0, 0, width, height);
          } else {
            if (!this.sourceCanvas) {
              this.sourceCanvas = document.createElement('canvas');
              this.sourceCtx = this.sourceCanvas.getContext('2d')!;
            }
            if (this.sourceCanvas.width !== width || this.sourceCanvas.height !== height) {
              this.sourceCanvas.width = width;
              this.sourceCanvas.height = height;
            }
            this.sourceCtx!.drawImage(frame, 0, 0, width, height);
            await this.runSegmentationOnSource(this.sourceCanvas, width, height);
          }

          const VideoFrameCtor = (window as any).VideoFrame;
          outFrame = new VideoFrameCtor(this.canvas, {
            timestamp: typeof frame.timestamp === 'number' ? frame.timestamp : Math.round(performance.now() * 1000),
          });
          await writer.write(outFrame);
        } catch (frameErr) {
          if (this.isProcessing) {
            console.warn('[VideoProcessor] WebCodecs frame processing error:', frameErr);
          }
        } finally {
          try { outFrame?.close(); } catch (_) {}
          try { frame.close(); } catch (_) {}
        }
      }
    } catch (loopErr) {
      if (this.isProcessing) {
        console.warn('[VideoProcessor] WebCodecs loop ended:', loopErr);
      }
    } finally {
      try { reader.releaseLock(); } catch (_) {}
      try { writer.releaseLock(); } catch (_) {}
    }
  }

  private cleanupWebCodecsHandles() {
    if (this.webCodecsReader) {
      try { void this.webCodecsReader.cancel(); } catch (_) {}
      this.webCodecsReader = null;
    }
    if (this.webCodecsWriter) {
      try { void this.webCodecsWriter.close(); } catch (_) {}
      this.webCodecsWriter = null;
    }
    if (this.trackGenerator) {
      try { this.trackGenerator.stop?.(); } catch (_) {}
      this.trackGenerator = null;
    }
    this.trackProcessor = null;
  }

  private startBackgroundWorkerTicker(): boolean {
    if (this.backgroundWorker) return true;
    if (
      typeof Worker === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      return false;
    }
    try {
      const workerCode = `
        let timer = null;
        self.onmessage = function(e) {
          if (e.data === 'start') {
            if (!timer) {
              timer = setInterval(function() { self.postMessage('tick'); }, 33);
            }
          } else if (e.data === 'stop') {
            if (timer) {
              clearInterval(timer);
              timer = null;
            }
          }
        };
      `;
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      worker.onmessage = () => {
        if (this.isProcessing && !this.isFrameInFlight) {
          this.processFrame();
        }
      };
      worker.postMessage('start');
      this.backgroundWorker = worker;
      this.backgroundWorkerUrl = url;
      return true;
    } catch {
      return false;
    }
  }

  private stopBackgroundWorkerTicker() {
    if (this.backgroundWorker) {
      try {
        this.backgroundWorker.postMessage('stop');
        this.backgroundWorker.terminate();
      } catch (_) {}
      this.backgroundWorker = null;
    }
    if (this.backgroundWorkerUrl) {
      try { URL.revokeObjectURL(this.backgroundWorkerUrl); } catch (_) {}
      this.backgroundWorkerUrl = null;
    }
  }

  private scheduleNextFrame = () => {
    if (!this.isProcessing || !this.rawStream) return;

    if (this.backgroundTimerId) {
      clearTimeout(this.backgroundTimerId);
      this.backgroundTimerId = null;
    }

    if (typeof document !== 'undefined' && document.hidden) {
      // Tab is backgrounded/minimized on Safari/Firefox:
      // Prefer a Web Worker setInterval ticker (exempt from main-thread 1fps timer clamping),
      // falling back to setTimeout when Workers are unavailable.
      if (!this.startBackgroundWorkerTicker()) {
        this.backgroundTimerId = setTimeout(this.processFrame, 33);
      }
    } else {
      this.stopBackgroundWorkerTicker();
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        this.animationFrameId = requestAnimationFrame(this.processFrame);
      } else {
        this.backgroundTimerId = setTimeout(this.processFrame, 33);
      }
    }
  };

  private handleVisibilityChange = () => {
    if (!this.isProcessing || !this.rawStream || this.pipelineMode === 'webcodecs') return;

    if (this.backgroundTimerId) {
      clearTimeout(this.backgroundTimerId);
      this.backgroundTimerId = null;
    }
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = 0;
    }
    if (typeof document !== 'undefined' && !document.hidden) {
      this.stopBackgroundWorkerTicker();
    }

    this.processFrame();
  };

  public onDegraded?: (severity: 'warning' | 'emergency') => void;
  private warningFrameCount = 0;
  private emergencyFrameCount = 0;

  private compositeSegmentedResult(
    source: HTMLVideoElement | HTMLCanvasElement,
    result: any,
    width: number,
    height: number
  ) {
    this.ctx.save();
    this.ctx.clearRect(0, 0, width, height);

    if (result.categoryMask) {
      const mask = result.categoryMask;

      // Lazy initialize mask canvas
      if (!this.maskCanvas) {
        this.maskCanvas = document.createElement('canvas');
        this.maskCtx = this.maskCanvas.getContext('2d')!;
      }

      if (this.maskCanvas.width !== mask.width || this.maskCanvas.height !== mask.height) {
        this.maskCanvas.width = mask.width;
        this.maskCanvas.height = mask.height;
        this.maskImageData = this.maskCtx!.createImageData(mask.width, mask.height);
      }

      const maskArray = mask.getAsUint8Array();
      const data32 = new Uint32Array(this.maskImageData!.data.buffer);
      const len = maskArray.length;

      // Convert 1-channel mask to 4-channel ImageData using 32-bit writes for 4x performance
      for (let i = 0; i < len; i++) {
        // Write 0xFF000000 (Alpha 255) for background, 0x00000000 for person.
        data32[i] = maskArray[i] === 0 ? 0xFF000000 : 0x00000000;
      }
      this.maskCtx!.putImageData(this.maskImageData!, 0, 0);

      // 1. Draw the person mask
      this.ctx.drawImage(this.maskCanvas, 0, 0, width, height);

      // 2. Draw the video ON TOP of the mask, keeping only pixels where mask exists
      this.ctx.globalCompositeOperation = 'source-in';
      this.ctx.drawImage(source, 0, 0, width, height);

      // 3. Draw Background UNDERNEATH
      this.ctx.globalCompositeOperation = 'destination-over';
      if (this.mode === 'image' && this.backgroundImage) {
        this.ctx.drawImage(this.backgroundImage, 0, 0, width, height);
      } else if (this.mode === 'blur') {
        // Fast Blur Optimization: downscale 4x, blur 4px, upscale back
        if (!this.blurCanvas) {
          this.blurCanvas = document.createElement('canvas');
          this.blurCtx = this.blurCanvas.getContext('2d')!;
        }
        const bw = Math.max(1, Math.floor(width / 4));
        const bh = Math.max(1, Math.floor(height / 4));

        if (this.blurCanvas.width !== bw || this.blurCanvas.height !== bh) {
          this.blurCanvas.width = bw;
          this.blurCanvas.height = bh;
        }

        this.blurCtx!.filter = 'blur(4px)';
        this.blurCtx!.drawImage(source, 0, 0, bw, bh);

        this.ctx.drawImage(this.blurCanvas, 0, 0, width, height);
      }
    } else {
      // Fallback if no mask
      this.ctx.drawImage(source, 0, 0, width, height);
    }
    this.ctx.restore();
  }

  private recordPerformanceSample(processTime: number) {
    if (processTime > 120) {
      this.emergencyFrameCount++;
      this.warningFrameCount++;
      if (this.emergencyFrameCount > 5) {
        console.warn("[VideoProcessor] Auto-degrading VB due to severe performance (emergency)");
        this.emergencyFrameCount = 0;
        this.warningFrameCount = 0;
        if (this.onDegraded) this.onDegraded('emergency');
      }
    } else if (processTime > 80) {
      this.warningFrameCount++;
      this.emergencyFrameCount = Math.max(0, this.emergencyFrameCount - 1);
      if (this.warningFrameCount > 15) {
        console.warn("[VideoProcessor] Auto-degrading VB due to poor performance (warning)");
        this.warningFrameCount = 0;
        if (this.onDegraded) this.onDegraded('warning');
      }
    } else {
      this.warningFrameCount = Math.max(0, this.warningFrameCount - 1);
      this.emergencyFrameCount = Math.max(0, this.emergencyFrameCount - 1);
    }
  }

  private runSegmentationOnSource(
    source: HTMLVideoElement | HTMLCanvasElement,
    width: number,
    height: number
  ): Promise<void> {
    return new Promise((resolve) => {
      if (!this.segmenter) {
        this.ctx.drawImage(source, 0, 0, width, height);
        resolve();
        return;
      }
      const startTimeMs = performance.now();
      this.segmenter.segmentForVideo(source, startTimeMs, (result) => {
        const processTime = performance.now() - startTimeMs;
        this.recordPerformanceSample(processTime);
        this.compositeSegmentedResult(source, result, width, height);
        resolve();
      });
    });
  }

  private processFrame = () => {
    if (!this.isProcessing || !this.rawStream) return;

    if (this.videoElement.readyState >= 2) {
      if (this.videoElement.videoWidth > 0) {
        const { width: targetWidth, height: targetHeight } = capDimensionsTo720p(
          this.videoElement.videoWidth,
          this.videoElement.videoHeight
        );

        if (this.canvas.width !== targetWidth || this.canvas.height !== targetHeight) {
          this.canvas.width = targetWidth;
          this.canvas.height = targetHeight;
        }
      }

      const { width, height } = this.canvas;

      // Pass-through if mode is none OR if segmenter isn't loaded yet (fallback so we don't show a black screen)
      if (this.mode === 'none' || !this.segmenter) {
        this.ctx.drawImage(this.videoElement, 0, 0, width, height);
        this.scheduleNextFrame();
      } else {
        this.isFrameInFlight = true;
        const startTimeMs = performance.now();
        this.segmenter.segmentForVideo(this.videoElement, startTimeMs, (result) => {
          const processTime = performance.now() - startTimeMs;
          this.recordPerformanceSample(processTime);
          this.compositeSegmentedResult(this.videoElement, result, width, height);
          this.isFrameInFlight = false;

          if (this.isProcessing) {
            this.scheduleNextFrame();
          }
        });
      }
    } else {
      // If video isn't ready or segmenter isn't loaded yet, try again next frame
      this.scheduleNextFrame();
    }
  };

  public stopProcessing() {
    this.isProcessing = false;
    this.isFrameInFlight = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = 0;
    }
    if (this.backgroundTimerId) {
      clearTimeout(this.backgroundTimerId);
      this.backgroundTimerId = null;
    }
    this.stopBackgroundWorkerTicker();
    this.cleanupWebCodecsHandles();

    if (this.videoElement) {
      if (typeof this.videoElement.pause === 'function') this.videoElement.pause();
      this.videoElement.srcObject = null;
      if (typeof this.videoElement.removeAttribute === 'function') this.videoElement.removeAttribute('src');
      if (typeof this.videoElement.load === 'function') this.videoElement.load();
    }

    if (this.processedStream) {
      if (typeof this.processedStream.getTracks === 'function') {
        this.processedStream.getTracks().forEach((t) => {
          if (typeof t.stop === 'function') t.stop();
          if (typeof this.processedStream?.removeTrack === 'function') {
            this.processedStream.removeTrack(t);
          }
        });
      }
    }

    // Recreate the canvas to prevent Chrome "ended track" bug on subsequent captureStream calls
    this.canvas = document.createElement('canvas');
    this.canvas.width = 640;
    this.canvas.height = 480;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;

    this.rawStream = null;
    this.processedStream = null;
  }
}
