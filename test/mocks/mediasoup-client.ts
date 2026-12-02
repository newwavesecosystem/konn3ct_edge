export class Device {
  loaded = false;
  rtpCapabilities = { codecs: [{ kind: 'audio', mimeType: 'audio/opus' }, { kind: 'video', mimeType: 'video/vp8' }] };
  async load(_opts: any) {
    this.loaded = true;
  }
  canProduce(_kind: string) {
    return true;
  }
  createSendTransport(_params: any) {
    return {};
  }
  createRecvTransport(_params: any) {
    return {};
  }
}
export const types = {};
export default { Device, types };
