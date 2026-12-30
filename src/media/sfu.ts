import * as mediasoup from 'mediasoup';
import { Worker, Router, Transport, WebRtcTransport, Producer, Consumer, AudioLevelObserver } from 'mediasoup/node/lib/types';
import { config } from './config';
import { logger } from '../logger';
import * as promClient from 'prom-client';

const workerGauge = new promClient.Gauge({ name: 'konn3ct_active_workers', help: 'Number of active Mediasoup workers' });
const routerGauge = new promClient.Gauge({ name: 'konn3ct_active_routers', help: 'Number of active routers' });
const transportGauge = new promClient.Gauge({ name: 'konn3ct_active_transports', help: 'Number of active transports' });
const producerGauge = new promClient.Gauge({ name: 'konn3ct_active_producers', help: 'Number of active producers' });
const consumerGauge = new promClient.Gauge({ name: 'konn3ct_active_consumers', help: 'Number of active consumers' });

// Phase 0 Deep Metrics
const inboundBitrateGauge = new promClient.Gauge({ name: 'konn3ct_inbound_bitrate', help: 'Total inbound WebRTC bitrate' });
const outboundBitrateGauge = new promClient.Gauge({ name: 'konn3ct_outbound_bitrate', help: 'Total outbound WebRTC bitrate' });
const packetLossGauge = new promClient.Gauge({ name: 'konn3ct_packet_loss_total', help: 'Total packet loss count' });
const nackCountGauge = new promClient.Gauge({ name: 'konn3ct_nack_total', help: 'Total NACK count' });
const pliCountGauge = new promClient.Gauge({ name: 'konn3ct_pli_total', help: 'Total PLI count' });
const firCountGauge = new promClient.Gauge({ name: 'konn3ct_fir_total', help: 'Total FIR count' });
const roomCreationLatencyGauge = new promClient.Gauge({ name: 'konn3ct_room_creation_latency_ms', help: 'Time to create a mediasoup router' });
const iceFailureGauge = new promClient.Gauge({ name: 'konn3ct_ice_failure_total', help: 'Total ICE failures' });




// Store workers, and map roomId -> Router
const workers: Worker[] = [];
let nextWorkerIdx = 0;

export const routers = new Map<string, Router>();
export const transports = new Map<string, Transport>();
export const producers = new Map<string, Producer>();
export const consumers = new Map<string, Consumer>();
const consumerToTransportId = new Map<string, string>();
const audioObservers = new Map<string, AudioLevelObserver>();

// Multi-Worker Router and Pipe Routing Maps
export const roomRelayRouters = new Map<string, Router[]>();
const transportToRouterMap = new Map<string, Router>();
export const routerTransportsCount = new Map<string, number>();
const roomProducers = new Map<string, Set<Producer>>();
const relayCreationLocks = new Map<string, Promise<Router>>();
const pipedProducersPerRelay = new Map<string, Set<string>>();

async function pipeProducerToRelayOnce(primaryRouter: Router, relayRouter: Router, producerId: string): Promise<void> {
  if (primaryRouter.closed || relayRouter.closed || primaryRouter.id === relayRouter.id) return;
  let pipedSet = pipedProducersPerRelay.get(relayRouter.id);
  if (!pipedSet) {
    pipedSet = new Set<string>();
    pipedProducersPerRelay.set(relayRouter.id, pipedSet);
  }
  if (pipedSet.has(producerId)) return;
  pipedSet.add(producerId);
  try {
    await primaryRouter.pipeToRouter({ producerId, router: relayRouter });
  } catch (err) {
    pipedSet.delete(producerId);
    throw err;
  }
}

// --- Telemetry Data Structures ---
const consumerLatencies: { canConsume: number, consume: number, total: number }[] = [];

setInterval(async () => {
  // Worker Resource Usage
  for (const worker of workers) {
    try {
      const usage = await worker.getResourceUsage();
      let routerCount = 0;
      let transportCount = 0;
      let producerCount = 0;
      let consumerCount = 0;
      
      // Correlate with worker
      for (const router of routers.values()) {
        if ((router as any).appData?.workerPid === worker.pid) {
          routerCount++;
        }
      }
      
      // Global counts as fallback
      transportCount = transports.size;
      producerCount = producers.size;
      consumerCount = consumers.size;

      logger.info(`[Telemetry] Worker ${worker.pid} CPU: user=${usage.ru_utime}ms, sys=${usage.ru_stime}ms, RSS=${usage.ru_maxrss}kb. Globals: Transports=${transportCount}, Producers=${producerCount}, Consumers=${consumerCount}, Routers=${routerCount}`);
      
      workerGauge.set(workers.length);
      routerGauge.set(routers.size);
      transportGauge.set(transportCount);
      producerGauge.set(producerCount);
      consumerGauge.set(consumerCount);
    } catch (e) {
      logger.warn('Failed to get worker resource usage', e);
    }
  }
  
  // Latency Percentiles
  if (consumerLatencies.length > 0) {
    const latencies = consumerLatencies.splice(0, consumerLatencies.length); // clear and grab
    latencies.sort((a, b) => a.total - b.total);
    const getP = (p: number) => latencies[Math.floor((latencies.length - 1) * p)].total.toFixed(1);
    const fastest = latencies[0].total.toFixed(1);
    const slowest = latencies[latencies.length - 1].total.toFixed(1);
    const p50 = getP(0.5);
    const p95 = getP(0.95);
    const p99 = getP(0.99);
    
    // Average sub-stages
    const avgCanConsume = (latencies.reduce((sum, l) => sum + l.canConsume, 0) / latencies.length).toFixed(1);
    const avgConsume = (latencies.reduce((sum, l) => sum + l.consume, 0) / latencies.length).toFixed(1);
    
    logger.info(`[Telemetry] Consumer Latency (${latencies.length} samples): Fastest=${fastest}ms, P50=${p50}ms, P95=${p95}ms, P99=${p99}ms, Slowest=${slowest}ms. Sub-stages Avg: canConsume=${avgCanConsume}ms, consume=${avgConsume}ms`);
  }
}, 5000).unref?.();

// --- Phase 0 Deep WebRTC Stats Polling ---
setInterval(async () => {
  let inBitrate = 0;
  let outBitrate = 0;
  let packetLoss = 0;
  let nackCount = 0;
  let pliCount = 0;
  let firCount = 0;

  for (const transport of transports.values()) {
    try {
      const stats = await transport.getStats();
      for (const stat of stats as any[]) {
        if (stat.type === 'inbound-rtp') {
          inBitrate += stat.bitrate || 0;
          packetLoss += stat.packetsLost || 0;
          nackCount += stat.nackCount || 0;
          pliCount += stat.pliCount || 0;
          firCount += stat.firCount || 0;
        } else if (stat.type === 'outbound-rtp') {
          outBitrate += stat.bitrate || 0;
        }
      }
    } catch (e) {
      // transport may be closed, ignore
    }
  }

  inboundBitrateGauge.set(inBitrate);
  outboundBitrateGauge.set(outBitrate);
  packetLossGauge.set(packetLoss);
  nackCountGauge.set(nackCount);
  pliCountGauge.set(pliCount);
  firCountGauge.set(firCount);

  if (process.env.SFU_QA_TELEMETRY_ENABLED === 'true') {
    await emitSfuQaTelemetrySnapshot();
  }
}, 15000).unref?.();

export interface SfuQaMediaEntry {
  id: string;
  kind: string;
  paused: boolean;
  ssrc?: number;
  packetsReceived?: number;
  packetsSent?: number;
  packetsLost?: number;
  bitrate?: number;
}

/**
 * Authorized staging/QA SFU RTP & SSRC diagnostic snapshot (PII-free per KV12-11).
 * Only emitted when SFU_QA_TELEMETRY_ENABLED=true.
 */
export async function collectSfuQaTelemetrySnapshot(): Promise<{
  event: 'sfu_qa_rtp_snapshot';
  timestamp: string;
  routers: number;
  transports: number;
  producers: SfuQaMediaEntry[];
  consumers: SfuQaMediaEntry[];
}> {
  const producerEntries: SfuQaMediaEntry[] = [];
  for (const [id, producer] of producers.entries()) {
    try {
      const stats = await producer.getStats();
      const rtp = (stats as any[])?.find((s) => s.type === 'inbound-rtp') || (stats as any[])?.[0];
      producerEntries.push({
        id,
        kind: producer.kind,
        paused: producer.paused,
        ssrc: rtp?.ssrc,
        packetsReceived: rtp?.packetCount ?? rtp?.packetsReceived,
        packetsLost: rtp?.packetsLost,
        bitrate: rtp?.bitrate,
      });
    } catch {
      // producer may be closed during polling
    }
  }

  const consumerEntries: SfuQaMediaEntry[] = [];
  for (const [id, consumer] of consumers.entries()) {
    try {
      const stats = await consumer.getStats();
      const rtp = (stats as any[])?.find((s) => s.type === 'outbound-rtp') || (stats as any[])?.[0];
      consumerEntries.push({
        id,
        kind: consumer.kind,
        paused: consumer.paused,
        ssrc: rtp?.ssrc,
        packetsSent: rtp?.packetCount ?? rtp?.packetsSent,
        packetsLost: rtp?.packetsLost,
        bitrate: rtp?.bitrate,
      });
    } catch {
      // consumer may be closed during polling
    }
  }

  return {
    event: 'sfu_qa_rtp_snapshot',
    timestamp: new Date().toISOString(),
    routers: routers.size,
    transports: transports.size,
    producers: producerEntries,
    consumers: consumerEntries,
  };
}

async function emitSfuQaTelemetrySnapshot(): Promise<void> {
  try {
    const snapshot = await collectSfuQaTelemetrySnapshot();
    if (snapshot.producers.length > 0 || snapshot.consumers.length > 0) {
      logger.info(`[SFU_QA_TELEMETRY] ${JSON.stringify(snapshot)}`);
    }
  } catch (e) {
    logger.warn('[SFU_QA_TELEMETRY] Failed to collect snapshot', e);
  }
}
// ----------------------------------


/**
 * Initialize mediasoup workers based on CPU cores
 */
export async function initializeWorkers() {
  const { numWorkers } = config.mediasoup;
  
  for (let i = 0; i < numWorkers; i++) {
    const worker = await mediasoup.createWorker(config.mediasoup.worker);
    attachWorkerListeners(worker);
    workers.push(worker);
  }
  
  logger.info(`Initialized ${workers.length} mediasoup workers`);
}

/**
 * Attach lifecycle listeners to a worker.
 * On death, spawn a replacement instead of crashing the process.
 */
function attachWorkerListeners(worker: Worker) {
  worker.on('died', () => {
    logger.error(
      `mediasoup Worker pid=${worker.pid} died — spawning replacement worker`
    );
    spawnReplacementWorker(worker);
  });
}

/**
 * Replace a dead worker in the pool with a fresh one.
 * Active transports/producers/consumers on the dead worker will close naturally
 * (their 'transportclose' / 'producerclose' events fire automatically).
 * New rooms will be routed to the replacement worker via round-robin.
 */
async function spawnReplacementWorker(deadWorker: Worker) {
  try {
    const idx = workers.indexOf(deadWorker);
    const newWorker = await mediasoup.createWorker(config.mediasoup.worker);
    attachWorkerListeners(newWorker);

    if (idx !== -1) {
      workers[idx] = newWorker;
    } else {
      workers.push(newWorker);
    }

    logger.info(
      `Replacement mediasoup worker started. New pid=${newWorker.pid} ` +
      `(replaced slot ${idx !== -1 ? idx : 'new'}). Total workers: ${workers.length}`
    );
  } catch (err) {
    logger.error('Failed to spawn replacement mediasoup worker:', err);
    // Only exit if we have no workers left at all — otherwise keep serving
    if (workers.filter(w => !w.closed).length === 0) {
      logger.error('All mediasoup workers are dead. Shutting down.');
      process.exit(1);
    }
  }
}


/**
 * Get the next worker via round-robin
 */
function getWorker(): Worker {
  const worker = workers[nextWorkerIdx];
  nextWorkerIdx = (nextWorkerIdx + 1) % workers.length;
  return worker;
}

const routersPromises = new Map<string, Promise<Router>>();

/**
 * Create or get a Router for a specific room
 */
export async function getOrCreateRouter(roomId: string): Promise<Router> {
  if (routers.has(roomId)) {
    return routers.get(roomId)!;
  }
  
  if (routersPromises.has(roomId)) {
    return routersPromises.get(roomId)!;
  }

  const promise = (async () => {
    const startMs = performance.now();
    const worker = getWorker();
    const router = await worker.createRouter({ mediaCodecs: config.mediasoup.router.mediaCodecs });
    router.appData.workerPid = worker.pid;
    
    routers.set(roomId, router);
    logger.info(`Router created for room ${roomId}`);
    roomCreationLatencyGauge.set(performance.now() - startMs);
    return router;
  })();

  routersPromises.set(roomId, promise);
  
  try {
    const router = await promise;
    return router;
  } finally {
    routersPromises.delete(roomId);
  }
}

export function getRouter(routerIdOrRoomId: string): Router | undefined {
  if (routers.has(routerIdOrRoomId)) {
    return routers.get(routerIdOrRoomId);
  }
  for (const router of routers.values()) {
    if (router.id === routerIdOrRoomId) {
      return router;
    }
  }
  return undefined;
}

/**
 * Close a Router and remove it from memory (including all relay routers for this room)
 */
export function closeRouter(roomId: string) {
  const router = routers.get(roomId);
  if (router) {
    router.close();
    routers.delete(roomId);
    routerTransportsCount.delete(router.id);
    for (const [tid, r] of transportToRouterMap.entries()) {
      if (r.id === router.id) transportToRouterMap.delete(tid);
    }
    logger.info(`Primary Router closed for room ${roomId}`);
  }

  const relays = roomRelayRouters.get(roomId);
  if (relays && relays.length > 0) {
    for (const relay of relays) {
      try {
        relay.close();
        routers.delete(relay.id);
        routerTransportsCount.delete(relay.id);
        pipedProducersPerRelay.delete(relay.id);
        for (const [tid, r] of transportToRouterMap.entries()) {
          if (r.id === relay.id) transportToRouterMap.delete(tid);
        }
      } catch (e) {}
    }
    roomRelayRouters.delete(roomId);
    logger.info(`Closed ${relays.length} relay routers for room ${roomId}`);
  }

  roomProducers.delete(roomId);
}

/**
 * Returns the router associated with a specific transport
 */
export function getRouterForTransport(transportId: string): Router | undefined {
  return transportToRouterMap.get(transportId);
}

const MAX_RECV_TRANSPORTS_PER_ROUTER = 50;

/**
 * Create a WebRTC Transport for a client to send/receive media.
 * Automatically distributes recv transports across worker routers when exceeding threshold.
 */
export async function createWebRtcTransport(roomId: string, direction: 'send' | 'recv' = 'send') {
  const primaryRouter = await getOrCreateRouter(roomId);
  let targetRouter: Router = primaryRouter;

  if (direction === 'recv' && workers.length > 1) {
    const currentPrimaryCount = routerTransportsCount.get(primaryRouter.id) || 0;
    if (currentPrimaryCount >= MAX_RECV_TRANSPORTS_PER_ROUTER) {
      if (!roomRelayRouters.has(roomId)) {
        roomRelayRouters.set(roomId, []);
      }
      const existingRelays = roomRelayRouters.get(roomId)!;
      const maxRelaysPerRoom = Math.max(workers.length - 1, 7);
      let selectedRelay = existingRelays.find(r => !r.closed && (routerTransportsCount.get(r.id) || 0) < MAX_RECV_TRANSPORTS_PER_ROUTER);

      if (!selectedRelay && existingRelays.length >= maxRelaysPerRoom) {
        // All worker relay routers are created; balance evenly across the least-loaded active router
        const candidateRouters = [primaryRouter, ...existingRelays].filter(r => !r.closed);
        selectedRelay = candidateRouters.reduce((leastLoaded, candidate) => {
          const leastCount = routerTransportsCount.get(leastLoaded.id) || 0;
          const candidateCount = routerTransportsCount.get(candidate.id) || 0;
          return candidateCount < leastCount ? candidate : leastLoaded;
        }, candidateRouters[0]);
      }

      if (!selectedRelay) {
        if (relayCreationLocks.has(roomId)) {
          selectedRelay = await relayCreationLocks.get(roomId)!;
        } else {
          const createRelayPromise = (async () => {
            // Pick a worker distinct from primaryRouter's worker whenever possible
            let worker = getWorker();
            if (workers.length > 1 && worker.pid === primaryRouter.appData?.workerPid) {
              worker = getWorker();
            }
            const newRelay = await worker.createRouter({ mediaCodecs: config.mediasoup.router.mediaCodecs });
            newRelay.appData.workerPid = worker.pid;
            newRelay.appData.isRelay = true;
            existingRelays.push(newRelay);
            routers.set(newRelay.id, newRelay);
            pipedProducersPerRelay.set(newRelay.id, new Set<string>());
            logger.info(`[MultiWorker] Spawned relay router ${newRelay.id} on worker ${worker.pid} for room ${roomId} (total relays: ${existingRelays.length})`);

            // Pipe all existing producers on primary router to this new relay router
            const existingProds = roomProducers.get(roomId);
            if (existingProds && existingProds.size > 0) {
              for (const prod of existingProds) {
                if (!prod.closed) {
                  try {
                    await pipeProducerToRelayOnce(primaryRouter, newRelay, prod.id);
                    logger.info(`[MultiWorker] Piped producer ${prod.id} to new relay router ${newRelay.id}`);
                  } catch (pipeErr) {
                    logger.warn(`[MultiWorker] Failed to pipe producer ${prod.id} to relay:`, pipeErr);
                  }
                }
              }
            }
            return newRelay;
          })();
          relayCreationLocks.set(roomId, createRelayPromise);
          try {
            selectedRelay = await createRelayPromise;
          } finally {
            relayCreationLocks.delete(roomId);
          }
        }
      }
      targetRouter = selectedRelay;
    }
  }

  const transport = await targetRouter.createWebRtcTransport({
    listenIps: config.mediasoup.webRtcTransport.listenIps,
    enableUdp: true,
    enableTcp: true,
    preferUdp: true,
    initialAvailableOutgoingBitrate: config.mediasoup.webRtcTransport.initialAvailableOutgoingBitrate
  });

  transports.set(transport.id, transport);
  transportToRouterMap.set(transport.id, targetRouter);
  transport.appData.direction = direction;
  if (direction === 'recv') {
    routerTransportsCount.set(targetRouter.id, (routerTransportsCount.get(targetRouter.id) || 0) + 1);
  }

  if (config.mediasoup.webRtcTransport.maxIncomingBitrate) {
    try {
      await transport.setMaxIncomingBitrate(config.mediasoup.webRtcTransport.maxIncomingBitrate);
    } catch (e) {
      logger.error('Failed to set max incoming bitrate:', e);
    }
  }

  transport.on('icestatechange', (iceState) => {
    logger.info(`Transport ${transport.id} icestatechange: ${iceState}`);
    if (iceState === 'disconnected' || iceState === 'closed') {
      iceFailureGauge.inc();
    }
  });

  transport.on('dtlsstatechange', (dtlsState) => {
    if (dtlsState === 'closed' || dtlsState === 'failed') {
      closeTransport(transport.id);
    }
  });

  return {
    id: transport.id,
    iceParameters: transport.iceParameters,
    iceCandidates: transport.iceCandidates,
    dtlsParameters: transport.dtlsParameters
  };
}

/**
 * Checks if a transport or room router can consume a given producer
 */
export async function canConsume(roomId: string, producerId: string, rtpCapabilities: any, transportId?: string): Promise<boolean> {
  const router = (transportId ? transportToRouterMap.get(transportId) : null) || await getOrCreateRouter(roomId);
  if (router.canConsume({ producerId, rtpCapabilities })) {
    return true;
  }
  // If target router is a relay router and producer exists on primaryRouter, pipe on-demand
  const primaryRouter = routers.get(roomId);
  const prod = producers.get(producerId);
  if (primaryRouter && prod && !prod.closed && router.id !== primaryRouter.id && !router.closed) {
    try {
      await pipeProducerToRelayOnce(primaryRouter, router, producerId);
      return router.canConsume({ producerId, rtpCapabilities });
    } catch (err) {
      logger.warn(`[MultiWorker] On-demand pipeToRouter failed in canConsume for producer ${producerId} -> relay ${router.id}:`, err);
    }
  }
  return false;
}

/**
 * Connect the transport using DTLS params from the client
 */
export async function connectTransport(transportId: string, dtlsParameters: any) {
  const transport = transports.get(transportId);
  if (!transport) throw new Error(`Transport ${transportId} not found`);
  
  await transport.connect({ dtlsParameters });
}

const audioObserversPromises = new Map<string, Promise<void>>();

/**
 * Setup Audio Level Observer for a room
 */
export async function setupAudioObserver(roomId: string, onSpeaking: (producerIds: string[]) => void) {
  if (audioObservers.has(roomId)) return;
  if (audioObserversPromises.has(roomId)) {
    await audioObserversPromises.get(roomId);
    return;
  }
  
  const promise = (async () => {
    const router = await getOrCreateRouter(roomId);
    
    const observer = await router.createAudioLevelObserver({
      maxEntries: 100,
      threshold: -60, // dBov (typical silence is below -60)
      interval: 300   // Trigger every 300ms
    });

    observer.on('volumes', (volumes) => {
      // volumes is array of { producer, volume }
      onSpeaking(volumes.map(v => v.producer.id));
    });
    
    observer.on('silence', () => {
      onSpeaking([]); // No one is talking
    });

    audioObservers.set(roomId, observer);
  })();

  audioObserversPromises.set(roomId, promise);
  try {
    await promise;
  } finally {
    audioObserversPromises.delete(roomId);
  }
}

/**
 * Clean up Audio Observer
 */
export function cleanupAudioObserver(roomId: string) {
  const observer = audioObservers.get(roomId);
  if (observer) {
    observer.close();
    audioObservers.delete(roomId);
  }
}

import { startTranscription, pauseTranscription, stopTranscription, updateUserSpokenLanguage } from './transcriber';

/**
 * Get a specific Producer by ID
 */
export function getProducer(producerId: string): Producer | undefined {
  return producers.get(producerId);
}

/**
 * Create a Producer (client sending media)
 */
export async function createProducer(
  transportId: string, 
  kind: 'audio' | 'video', 
  rtpParameters: any, 
  roomId?: string, 
  userId?: string, 
  userName?: string, 
  clientData?: { isBot?: boolean, role?: string },
  appData?: any,
  paused?: boolean
) {
  const transport = transports.get(transportId);
  if (!transport) throw new Error(`Transport ${transportId} not found`);

  const producer = await transport.produce({ 
    kind, 
    rtpParameters, 
    appData: appData || {}, 
    paused: !!paused 
  });
  producers.set(producer.id, producer);

  if (roomId) {
    if (!roomProducers.has(roomId)) {
      roomProducers.set(roomId, new Set());
    }
    roomProducers.get(roomId)!.add(producer);

    // Auto-pipe new producer to all existing relay routers for this room
    const relays = roomRelayRouters.get(roomId);
    if (relays && relays.length > 0) {
      const primaryRouter = routers.get(roomId);
      if (primaryRouter) {
        for (const relay of relays) {
          if (!relay.closed) {
            await pipeProducerToRelayOnce(primaryRouter, relay, producer.id).then(() => {
              logger.info(`[MultiWorker] Auto-piped new producer ${producer.id} (${kind}) to relay router ${relay.id}`);
            }).catch(pipeErr => {
              logger.warn(`[MultiWorker] Failed to auto-pipe new producer ${producer.id} to relay ${relay.id}:`, pipeErr);
            });
          }
        }
      }
    }
  }

  // If this is an audio producer and we know the room, add it to the room's AudioLevelObserver
  if (kind === 'audio' && roomId) {
    if (audioObserversPromises.has(roomId)) {
      await audioObserversPromises.get(roomId);
    }
    const observer = audioObservers.get(roomId);
    if (observer && !producer.closed) {
      observer.addProducer({ producerId: producer.id }).catch(e => {
        if (!producer.closed) {
          logger.warn(`AudioLevelObserver addProducer failed for ${producer.id}:`, e.message);
        }
      });
    }

    // Start server-side transcription only if unpaused/active microphone audio
    if (userId && userName && !paused && appData?.source !== 'screen-audio') {
      const router = transportToRouterMap.get(transportId) || routers.get(roomId);
      if (router) {
        startTranscription(producer, router, roomId, userId, userName, clientData).catch(e => {
          logger.error(`Failed to start transcription for ${userId}:`, e);
        });
      }
    }
  }

  producer.on('transportclose', () => {
    producer.close();
    producers.delete(producer.id);
  });

  return producer.id;
}

/**
 * Create a Consumer (client receiving media)
 */
export async function createConsumer(
  transportId: string,
  producerId: string,
  rtpCapabilities: any,
  router: Router,
  onProducerClose?: (consumerId: string) => void
) {
  const transport = transports.get(transportId);
  if (!transport) throw new Error(`Transport ${transportId} not found`);

  if (!router.canConsume({ producerId, rtpCapabilities })) {
    throw new Error('Client cannot consume this producer');
  }

  // Audio (Opus) has no keyframes and every 20ms packet is independently decodable.
  // Start audio consumers unpaused so audio flows immediately on consume without
  // depending on a fragile second WebSocket `resume` round-trip, while keeping
  // video consumers paused until the client attaches for a clean first keyframe.
  const producer = producers.get(producerId);
  const startPaused = producer ? producer.kind !== 'audio' : true;

  const consumer = await transport.consume({
    producerId,
    rtpCapabilities,
    paused: startPaused
  });

  // Fallback for piped/relay producers not tracked in the local `producers` map:
  // once created, `consumer.kind` is authoritative — unpause audio immediately.
  if (startPaused && consumer.kind === 'audio' && !consumer.closed) {
    await consumer.resume();
  }

  consumers.set(consumer.id, consumer);
  consumerToTransportId.set(consumer.id, transportId);

  consumer.on('transportclose', () => {
    consumer.close();
    consumers.delete(consumer.id);
    consumerToTransportId.delete(consumer.id);
  });

  consumer.on('producerclose', () => {
    consumer.close();
    consumers.delete(consumer.id);
    consumerToTransportId.delete(consumer.id);
    if (onProducerClose) {
      onProducerClose(consumer.id);
    }
  });

  return {
    id: consumer.id,
    producerId,
    kind: consumer.kind,
    rtpParameters: consumer.rtpParameters
  };
}

function scheduleSiblingCameraKeyframesForLayoutSwitch(screenConsumerId: string) {
  const recvTransportId = consumerToTransportId.get(screenConsumerId);
  if (!recvTransportId) return;
  for (const delayMs of [150, 500, 1100]) {
    const layoutKfTimer = setTimeout(() => {
      for (const [sibId, sib] of consumers.entries()) {
        if (
          sibId !== screenConsumerId &&
          consumerToTransportId.get(sibId) === recvTransportId &&
          sib.kind === 'video' &&
          !sib.closed &&
          !sib.paused &&
          typeof sib.requestKeyFrame === 'function'
        ) {
          const sibProd = producers.get(sib.producerId);
          if (!sibProd || (!sibProd.closed && !sibProd.paused && sibProd.appData?.source !== 'screen')) {
            sib.requestKeyFrame().catch(() => {});
          }
        }
      }
    }, delayMs);
    if (typeof (layoutKfTimer as any)?.unref === 'function') {
      (layoutKfTimer as any).unref();
    }
  }
}

/**
 * Resume a paused consumer
 */
export async function resumeConsumer(consumerId: string, clientCleanupStarted?: boolean): Promise<{ success: boolean; reason?: string }> {
  const consumer = consumers.get(consumerId);
  try {
    if (!consumer || consumer.closed) {
      logger.info(`[SFU] sfu_consumer_resume_skipped: consumer not found or closed for ${consumerId}`);
      return { success: false, reason: 'CONSUMER_NOT_FOUND_OR_CLOSED' };
    }
    const producer = producers.get(consumer.producerId);
    if (!producer || producer.closed) {
      logger.info(`[SFU] sfu_consumer_resume_skipped: producer closed for ${consumerId}`);
      return { success: false, reason: 'PRODUCER_CLOSED' };
    }
    if (clientCleanupStarted) {
      logger.info(`[SFU] sfu_consumer_resume_skipped: client cleanup started for ${consumerId}`);
      return { success: false, reason: 'CLIENT_CLEANUP_STARTED' };
    }

    if (!consumer.paused) {
      if (consumer.kind === 'video' && typeof consumer.requestKeyFrame === 'function') {
        consumer.requestKeyFrame().catch((kfErr: any) => {
          logger.warn(`[SFU] Non-fatal requestKeyFrame warning on already-unpaused video consumer ${consumerId}:`, kfErr?.message || kfErr);
        });
      }
      if (producer.appData?.source === 'screen') {
        const screenFollowUpTimer = setTimeout(() => {
          if (!consumer.closed && !consumer.paused && !producer.closed && !producer.paused) {
            consumer.requestKeyFrame().catch(() => {});
          }
        }, 650);
        if (typeof (screenFollowUpTimer as any)?.unref === 'function') {
          (screenFollowUpTimer as any).unref();
        }
        scheduleSiblingCameraKeyframesForLayoutSwitch(consumerId);
      }
      return { success: true };
    }

    await consumer.resume();
    // HF003.1 + HF002.4: Request immediate + 250ms post-mount server-side IDR keyframe on paused -> resumed video
    // transitions so newly remounted <video> decoders never stall on P-frames across 5+ repeated outage cycles.
    if (consumer.kind === 'video' && typeof consumer.requestKeyFrame === 'function') {
      consumer.requestKeyFrame().catch((kfErr: any) => {
        logger.warn(`[SFU] Non-fatal requestKeyFrame warning after resuming video consumer ${consumerId}:`, kfErr?.message || kfErr);
      });
      const followUpTimer = setTimeout(() => {
        if (!consumer.closed && !consumer.paused && !producer.closed && !producer.paused) {
          consumer.requestKeyFrame().catch(() => {});
        }
      }, 250);
      if (typeof (followUpTimer as any)?.unref === 'function') {
        (followUpTimer as any).unref();
      }
      // When a viewer resumes a screen-share consumer, StageView switches GridLayout -> ScreenShareLayout
      // and remounts sidebar ParticipantTile <video> decoders on that same recvTransport. Emit server-side
      // keyframes on sibling unpaused camera consumers so sidebar tiles paint immediately without client PLI.
      if (producer.appData?.source === 'screen') {
        const screenFollowUpTimer = setTimeout(() => {
          if (!consumer.closed && !consumer.paused && !producer.closed && !producer.paused) {
            consumer.requestKeyFrame().catch(() => {});
          }
        }, 650);
        if (typeof (screenFollowUpTimer as any)?.unref === 'function') {
          (screenFollowUpTimer as any).unref();
        }
        scheduleSiblingCameraKeyframesForLayoutSwitch(consumerId);
      }
    }
    return { success: true };
  } catch (err: any) {
    if (err.message && err.message.includes('Channel request handler with ID')) {
      logger.warn(`[SFU] sfu_consumer_resume_failed_closed: Expected Mediasoup closure for ${consumerId}`);
      return { success: false, reason: 'CHANNEL_CLOSED' };
    }
    logger.error(`[SFU] Error resuming consumer ${consumerId}:`, err);
    return { success: false, reason: err.message || 'SFU_RESUME_ERROR' };
  }
}

/**
 * Close a specific producer by ID (used when a client stops screen sharing)
 */
export async function pauseProducer(producerId: string): Promise<void> {
  const producer = producers.get(producerId);
  if (producer && !producer.closed) {
    await producer.pause();
  }
}

export async function resumeProducer(producerId: string): Promise<void> {
  const producer = producers.get(producerId);
  if (producer && !producer.closed) {
    await producer.resume();
  }
}

export function closeConsumer(consumerId: string): void {
  const consumer = consumers.get(consumerId);
  if (consumer && !consumer.closed) {
    consumer.close();
    consumers.delete(consumerId);
  }
  consumerToTransportId.delete(consumerId);
}

export function closeProducer(producerId: string, roomId?: string) {
  const producer = producers.get(producerId);
  const wasScreenProducer = Boolean(producer && producer.appData?.source === 'screen');
  if (producer && !producer.closed) {
    producer.close();
    producers.delete(producerId);
  }
  if (roomId && roomProducers.has(roomId)) {
    const set = roomProducers.get(roomId)!;
    for (const p of set) {
      if (p.id === producerId) {
        set.delete(p);
      }
    }
    // When a screen share stops, viewers switch ScreenShareLayout -> GridLayout and remount
    // ParticipantTile <video> elements. Push server-side keyframes to remaining active camera consumers.
    if (wasScreenProducer) {
      const remainingCameraProducerIds = new Set<string>();
      for (const p of set) {
        if (!p.closed && !p.paused && p.kind === 'video' && p.appData?.source !== 'screen') {
          remainingCameraProducerIds.add(p.id);
        }
      }
      if (remainingCameraProducerIds.size > 0) {
        for (const delayMs of [150, 450]) {
          const stopShareKfTimer = setTimeout(() => {
            for (const c of consumers.values()) {
              if (
                c.kind === 'video' &&
                !c.closed &&
                !c.paused &&
                remainingCameraProducerIds.has(c.producerId) &&
                typeof c.requestKeyFrame === 'function'
              ) {
                c.requestKeyFrame().catch(() => {});
              }
            }
          }, delayMs);
          if (typeof (stopShareKfTimer as any)?.unref === 'function') {
            (stopShareKfTimer as any).unref();
          }
        }
      }
    }
  }
}


/**
 * Create a Consumer with an optional producerclose callback so the signaling
 * server can notify the receiving client when the remote producer stops.
 */
export async function createConsumerWithCallback(
  transportId: string,
  producerId: string,
  rtpCapabilities: any,
  router: Router,
  onProducerClose: (consumerId: string) => void,
  onScore?: (score: number) => void
) {
  const startTotal = performance.now();
  const transport = transports.get(transportId);
  if (!transport) throw new Error(`Transport ${transportId} not found`);

  const startCanConsume = performance.now();
  if (!router.canConsume({ producerId, rtpCapabilities })) {
    throw new Error('Client cannot consume this producer');
  }
  const endCanConsume = performance.now();

  const startConsume = performance.now();
  // Start audio consumers unpaused (Opus has no keyframes); keep video paused for clean first keyframe.
  const producer = producers.get(producerId);
  const startPaused = producer ? producer.kind !== 'audio' : true;
  const consumer = await transport.consume({
    producerId,
    rtpCapabilities,
    paused: startPaused
  });
  if (startPaused && consumer.kind === 'audio' && !consumer.closed) {
    await consumer.resume();
  }
  const endConsume = performance.now();
  
  const endTotal = performance.now();
  consumerLatencies.push({
    canConsume: endCanConsume - startCanConsume,
    consume: endConsume - startConsume,
    total: endTotal - startTotal
  });

  consumers.set(consumer.id, consumer);
  consumerToTransportId.set(consumer.id, transportId);

  consumer.on('transportclose', () => {
    consumer.close();
    consumers.delete(consumer.id);
    consumerToTransportId.delete(consumer.id);
  });

  consumer.on('producerclose', () => {
    consumer.close();
    consumers.delete(consumer.id);
    consumerToTransportId.delete(consumer.id);
    onProducerClose(consumer.id); // Notify signaling server to forward event to client
  });

  consumer.on('score', (score) => {
    if (onScore) {
      // score is an object like { score: 10, producerScore: 10, ... }
      // We take the consumer's score (0-10, 10 is best)
      onScore(score.score);
    }
  });

  return {
    id: consumer.id,
    producerId,
    kind: consumer.kind,
    rtpParameters: consumer.rtpParameters
  };
}

/**
 * Close a specific transport by ID. This will automatically trigger 'transportclose'
 * on all its associated producers and consumers, cleaning them up cleanly.
 */
export function closeTransport(transportId: string) {
  const transport = transports.get(transportId);
  if (transport) {
    const router = transportToRouterMap.get(transportId);
    if (router) {
      const current = routerTransportsCount.get(router.id) || 1;
      if (transport.appData?.direction === 'recv') {
        const current = routerTransportsCount.get(router.id) || 1;
        routerTransportsCount.set(router.id, Math.max(0, current - 1));
      }
      transportToRouterMap.delete(transportId);
    }
    if (!transport.closed) {
      transport.close();
    }
    transports.delete(transportId);
  }
}

export async function restartIce(transportId: string) {
  const transport = transports.get(transportId) as WebRtcTransport;
  if (!transport || transport.closed) {
    throw new Error(`Transport ${transportId} not found or closed`);
  }
  const iceParameters = await transport.restartIce();
  return iceParameters;
}

export async function pauseConsumer(consumerId: string) {
  const consumer = consumers.get(consumerId);
  if (consumer) {
    await consumer.pause();
  }
}

export async function requestConsumerKeyFrame(consumerId: string): Promise<boolean> {
  const consumer = consumers.get(consumerId);
  if (!consumer || consumer.closed) {
    logger.info(`[SFU] sfu_keyframe_skipped: consumer not found or closed for ${consumerId}`);
    return false;
  }

  if (consumer.kind !== 'video' || consumer.paused) {
    logger.info(`[SFU] sfu_keyframe_skipped: non-video or paused consumer ${consumerId} (kind=${consumer.kind}, paused=${consumer.paused})`);
    return false;
  }

  const producer = producers.get(consumer.producerId);
  if (producer && (producer.closed || producer.paused)) {
    logger.info(`[SFU] sfu_keyframe_skipped: producer closed or paused for consumer ${consumerId}`);
    return false;
  }

  try {
    await consumer.requestKeyFrame();
    logger.info(`[SFU] sfu_keyframe_pli_transmitted: consumer=${consumerId}, producer=${consumer.producerId}`);
    return true;
  } catch (err: any) {
    logger.warn(`[SFU] sfu_keyframe_failed: consumer=${consumerId}, error=${err?.message || err}`);
    return false;
  }
}

export async function setConsumerPreferredLayersAndPriority(
  consumerId: string,
  spatialLayer?: number,
  temporalLayer?: number,
  priority?: number
) {
  const consumer = consumers.get(consumerId);
  if (consumer && !consumer.closed && consumer.kind === 'video') {
    try {
      const producer = producers.get(consumer.producerId);
      const isNonScalableScreenOrSimple =
        consumer.type === 'simple' || producer?.appData?.source === 'screen';
      if (typeof spatialLayer === 'number' && consumer.type !== 'simple') {
        await consumer.setPreferredLayers({ spatialLayer, temporalLayer });
      }
      if (typeof priority === 'number') {
        // Mediasoup C++ Transport::DistributeAvailableOutgoingBitrate() visits consumers in descending
        // priority order during Pass 1 (baseAllocation) AND uses a uint8_t loop `for (uint8_t i=1; i<=priority; ++i)`
        // that wraps around if priority == 255. Furthermore, SimpleConsumer (single-layer screen share)
        // always forwards 100% of RTP packets regardless of priority, whereas giving SimpleConsumer a higher
        // priority than SimulcastConsumer cameras consumes 100% of availableBitrate in Pass 1 whenever
        // screen-share motion exceeds BWE, starving SimulcastConsumer cameras to targetSpatialLayer = -1 ("Reconnecting video...").
        // Keep SimpleConsumer/screen at priority 1 so SimulcastConsumer cameras always secure base layer r0:t0 (~50kbps)
        // in Pass 1, while SimpleConsumer still claims all remaining Pass-1 bitrate before Pass-2 HD camera upgrades.
        const safePriority = isNonScalableScreenOrSimple
          ? 1
          : Math.max(2, Math.min(254, Math.floor(priority)));
        await consumer.setPriority(safePriority);
      }
    } catch (err) {
      logger.warn(`Failed to set layers/priority on consumer ${consumerId}:`, err);
    }
  }
}

export function handleTranscriptionMute(producerId: string, roomId: string, userId: string, userName: string, isMuted: boolean, clientData?: { isBot?: boolean, role?: string }) {
  if (isMuted) {
    pauseTranscription(producerId);
  } else {
    const producer = producers.get(producerId);
    const router = routers.get(roomId);
    if (producer && router && !producer.closed) {
      if (producer.paused) {
        producer.resume().catch(() => {});
      }
      startTranscription(producer, router, roomId, userId, userName, clientData).catch(e => {
        logger.error(`Failed to restart/resume transcription for ${userId} on unmute:`, e);
      });
    } else {
      logger.warn(`[SFU] handleTranscriptionMute could not find active producer ${producerId} or router for user ${userId} in room ${roomId}`);
    }
  }
}

export async function handleSpokenLanguageChange(roomId: string, userId: string, spokenLanguage: string) {
  await updateUserSpokenLanguage(roomId, userId, spokenLanguage);
}
