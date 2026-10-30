export class FilesetResolver {
  static async forVisionTasks(_wasmPath: string) {
    return {};
  }
}

export class ImageSegmenter {
  static async createFromOptions(_vision: any, _options: any) {
    return new ImageSegmenter();
  }
  segmentForVideo(_video: any, _timestamp: number, _callback?: any) {}
  close() {}
}
