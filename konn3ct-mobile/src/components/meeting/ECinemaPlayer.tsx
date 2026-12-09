import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { WebView } from 'react-native-webview';
import { Maximize2, Minimize2, Tv, X } from 'lucide-react-native';

export interface ECinemaActionPayload {
  action: 'play' | 'pause';
  time?: number;
}

export interface ECinemaPlayerProps {
  link: string;
  action: ECinemaActionPayload | null;
  isHostOrCoHost: boolean;
  isFullScreen: boolean;
  onToggleFullScreen: () => void;
  onStop?: () => void;
  onSendAction?: (action: 'play' | 'pause', time?: number) => void;
}

export function extractYouTubeVideoId(url: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  const match = trimmed.match(
    /(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?|live|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/i
  );
  if (match && match[1]) {
    return match[1];
  }
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function buildYouTubePlayerHtml(videoId: string, showControls: boolean): string {
  const safeId = videoId.replace(/[^a-zA-Z0-9_-]/g, '');
  const controlsVal = showControls ? 1 : 0;
  return `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <style>
    html, body, #player {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background-color: #000000;
      overflow: hidden;
    }
  </style>
</head>
<body>
  <div id="player"></div>
  <script src="https://www.youtube.com/iframe_api"></script>
  <script>
    var player = null;
    var isReady = false;
    var isProgrammatic = false;
    var programmaticTimer = null;
    var pendingSync = null;

    function postToApp(payload) {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
    }

    function applySync(action, time) {
      if (!isReady || !player) {
        pendingSync = { action: action, time: time };
        return;
      }
      isProgrammatic = true;
      if (programmaticTimer) clearTimeout(programmaticTimer);
      programmaticTimer = setTimeout(function() { isProgrammatic = false; }, 1200);

      try {
        if (typeof time === 'number' && !isNaN(time)) {
          var current = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : null;
          var drift = current !== null ? Math.abs(current - time) : 999;
          if (action === 'pause' || drift > 2.0) {
            player.seekTo(time, true);
          }
        }
        if (action === 'play') {
          player.playVideo();
        } else if (action === 'pause') {
          player.pauseVideo();
        }
      } catch (e) {}
    }

    window.__konnApplyECinemaSync = applySync;

    function onYouTubeIframeAPIReady() {
      player = new YT.Player('player', {
        width: '100%',
        height: '100%',
        videoId: '${safeId}',
        playerVars: {
          autoplay: 1,
          playsinline: 1,
          controls: ${controlsVal},
          rel: 0,
          modestbranding: 1,
          fs: 0,
          origin: 'https://meet.konn3ct.com'
        },
        events: {
          onReady: function() {
            isReady = true;
            postToApp({ type: 'ready' });
            if (pendingSync) {
              var s = pendingSync;
              pendingSync = null;
              applySync(s.action, s.time);
            }
          },
          onStateChange: function(event) {
            if (isProgrammatic) return;
            var currentTime = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : 0;
            if (event.data === YT.PlayerState.PLAYING) {
              postToApp({ type: 'state', action: 'play', time: currentTime });
            } else if (event.data === YT.PlayerState.PAUSED) {
              postToApp({ type: 'state', action: 'pause', time: currentTime });
            }
          }
        }
      });
    }
  </script>
</body>
</html>`;
}

export const ECinemaPlayer: React.FC<ECinemaPlayerProps> = ({
  link,
  action,
  isHostOrCoHost,
  isFullScreen,
  onToggleFullScreen,
  onStop,
  onSendAction,
}) => {
  const webViewRef = useRef<any>(null);
  const [isPlayerReady, setIsPlayerReady] = useState(false);

  const videoId = useMemo(() => extractYouTubeVideoId(link), [link]);

  useEffect(() => {
    setIsPlayerReady(false);
  }, [videoId]);

  const html = useMemo(() => {
    if (!videoId) return null;
    return buildYouTubePlayerHtml(videoId, isHostOrCoHost);
  }, [videoId, isHostOrCoHost]);

  // Push remote play/pause/seek sync into the YouTube IFrame player
  useEffect(() => {
    if (!action || !webViewRef.current || !videoId) return;
    const safeAction = action.action === 'pause' ? 'pause' : 'play';
    const safeTime = typeof action.time === 'number' && Number.isFinite(action.time) ? action.time : 'undefined';
    webViewRef.current.injectJavaScript(
      `window.__konnApplyECinemaSync && window.__konnApplyECinemaSync('${safeAction}', ${safeTime}); true;`
    );
  }, [action, isPlayerReady, videoId]);

  const handleMessage = (event: any) => {
    try {
      const data = JSON.parse(event?.nativeEvent?.data || '{}');
      if (data.type === 'ready') {
        setIsPlayerReady(true);
      } else if (data.type === 'state' && isHostOrCoHost && onSendAction) {
        if (data.action === 'play' || data.action === 'pause') {
          onSendAction(data.action, typeof data.time === 'number' ? data.time : 0);
        }
      }
    } catch (_) {}
  };

  return (
    <View style={[styles.container, isFullScreen && styles.fullScreenContainer]} testID="ecinema-player-container">
      {/* Header overlay */}
      <View style={styles.headerBar}>
        <View style={styles.titleRow}>
          <Tv size={14} color="#38bdf8" />
          <Text style={styles.titleText} numberOfLines={1}>
            eCinema Broadcast
          </Text>
        </View>
        <View style={styles.actionsRow}>
          <TouchableOpacity
            style={styles.iconBtn}
            onPress={onToggleFullScreen}
            testID="ecinema-fullscreen-toggle"
            activeOpacity={0.8}
          >
            {isFullScreen ? (
              <Minimize2 size={14} color="#ffffff" />
            ) : (
              <Maximize2 size={14} color="#ffffff" />
            )}
          </TouchableOpacity>
          {isHostOrCoHost && onStop && (
            <TouchableOpacity
              style={styles.stopBtn}
              onPress={onStop}
              testID="ecinema-stop-btn"
              activeOpacity={0.8}
            >
              <X size={13} color="#ffffff" />
              <Text style={styles.stopBtnText}>Stop</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Player body */}
      <View style={styles.playerBody}>
        {videoId && html ? (
          <>
            <WebView
              key={`ecinema-${videoId}`}
              ref={webViewRef}
              source={{ html, baseUrl: 'https://meet.konn3ct.com' }}
              style={styles.webview}
              javaScriptEnabled={true}
              domStorageEnabled={true}
              allowsInlineMediaPlayback={true}
              mediaPlaybackRequiresUserAction={false}
              allowsFullscreenVideo={false}
              onMessage={handleMessage}
              originWhitelist={['*']}
            />
            {!isPlayerReady && (
              <View style={styles.loadingOverlay} pointerEvents="none">
                <ActivityIndicator size="small" color="#38bdf8" />
                <Text style={styles.loadingText}>Loading eCinema...</Text>
              </View>
            )}
          </>
        ) : (
          <View style={styles.invalidBox}>
            <Text style={styles.invalidText}>Invalid eCinema Video Link</Text>
          </View>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  fullScreenContainer: {
    borderRadius: 0,
    borderWidth: 0,
  },
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.92)',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.08)',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  titleText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconBtn: {
    padding: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  stopBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#ef4444',
  },
  stopBtnText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '700',
  },
  playerBody: {
    flex: 1,
    position: 'relative',
    backgroundColor: '#000000',
  },
  webview: {
    flex: 1,
    backgroundColor: '#000000',
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  loadingText: {
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '600',
  },
  invalidBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  invalidText: {
    color: '#f8fafc',
    fontSize: 13,
    fontWeight: '600',
  },
});
