import { decodeScanPoints } from "./scan-points";

self.onmessage = async (event: MessageEvent<Blob>) => {
  try {
    const positions = await decodeScanPoints(event.data);
    self.postMessage({positions}, {transfer: [positions.buffer]});
  } catch (error) {
    self.postMessage({error: error instanceof Error ? error.message : String(error)});
  }
};
