import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  sources,
  buildSourceEmbedUrl,
  type SourceScanResult,
} from '../lib/sources';

interface UseSourceScannerParams {
  tmdbId?: number | string;
  type: 'movie' | 'show';
  season: number;
  episode: number;
  enabled?: boolean;
}

function createInitialResults(
  type: 'movie' | 'show',
  tmdbId?: number | string,
  season = 1,
  episode = 1
): Record<string, SourceScanResult> {
  const initial: Record<string, SourceScanResult> = {};
  for (const s of sources) {
    initial[s.id] = {
      sourceId: s.id,
      name: s.name,
      isFrench: s.isFrench,
      status: 'checking',
      playbackMode: 'embed',
      embedUrl: tmdbId ? buildSourceEmbedUrl(s, type, tmdbId, season, episode) : '',
    };
  }
  return initial;
}

function getTier(r: SourceScanResult): number {
  if (r.status === 'available') {
    if (r.playbackMode === 'direct') return 0;
    if (!r.shielded) return 1;
    return 2;
  }
  if (r.status === 'checking') return 3;
  return 4;
}

export function useSourceScanner({
  tmdbId,
  type,
  season,
  episode,
  enabled = true,
}: UseSourceScannerParams) {
  const [scanTrigger, setScanTrigger] = useState(0);
  const [resultsMap, setResultsMap] = useState<Record<string, SourceScanResult>>(() =>
    createInitialResults(type, tmdbId, season, episode)
  );
  const [isScanning, setIsScanning] = useState<boolean>(Boolean(tmdbId && enabled));
  const [scannedCount, setScannedCount] = useState(0);
  const [statusMessage, setStatusMessage] = useState<string>(
    `Loading ${sources[0]?.name || 'sources'}...`
  );
  const [autoSelectedResult, setAutoSelectedResult] = useState<SourceScanResult | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const autoSelectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasAutoSelectedRef = useRef(false);

  const rescan = useCallback(() => {
    setScanTrigger((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (!tmdbId || !enabled) {
      setIsScanning(false);
      return;
    }

    if (autoSelectTimerRef.current) {
      clearTimeout(autoSelectTimerRef.current);
      autoSelectTimerRef.current = null;
    }
    if (stepTimerRef.current) {
      clearInterval(stepTimerRef.current);
      stepTimerRef.current = null;
    }

    hasAutoSelectedRef.current = false;
    setAutoSelectedResult(null);
    setScanError(null);
    setScannedCount(0);
    setIsScanning(true);
    setStatusMessage(`Loading ${sources[0]?.name || 'sources'}...`);
    setResultsMap(createInitialResults(type, tmdbId, season, episode));

    // Smoothly step through source names while backend probes run in parallel
    let stepIdx = 0;
    stepTimerRef.current = setInterval(() => {
      stepIdx += 1;
      if (stepIdx < sources.length) {
        setStatusMessage(`Trying ${sources[stepIdx].name}...`);
      } else {
        setStatusMessage('Finding another source...');
      }
    }, 650);

    const params = new URLSearchParams({
      type,
      tmdbId: String(tmdbId),
      season: String(season),
      episode: String(episode),
    });

    const es = new EventSource(`/api/sources/scan?${params.toString()}`);
    let bestUnshieldedEmbed: SourceScanResult | null = null;
    let bestShieldedEmbed: SourceScanResult | null = null;
    const directSourceIds = new Set(
      sources.filter((s) => s.directCapable).map((s) => s.id)
    );
    const finishedDirectIds = new Set<string>();

    const commitAutoSelection = (chosen: SourceScanResult) => {
      if (hasAutoSelectedRef.current) return;
      hasAutoSelectedRef.current = true;
      if (autoSelectTimerRef.current) {
        clearTimeout(autoSelectTimerRef.current);
        autoSelectTimerRef.current = null;
      }
      if (stepTimerRef.current) {
        clearInterval(stepTimerRef.current);
        stepTimerRef.current = null;
      }
      setAutoSelectedResult(chosen);
    };

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);

        if (data.type === 'result' && data.result) {
          const result: SourceScanResult = data.result;
          setResultsMap((prev) => ({
            ...prev,
            [result.sourceId]: result,
          }));
          setScannedCount((c) => c + 1);

          if (directSourceIds.has(result.sourceId)) {
            finishedDirectIds.add(result.sourceId);
          }

          if (!hasAutoSelectedRef.current && result.status === 'available') {
            if (result.playbackMode === 'direct') {
              commitAutoSelection(result);
              return;
            } else if (!result.shielded) {
              if (!bestUnshieldedEmbed) {
                bestUnshieldedEmbed = result;
                // Wait for all direct-stream extractors to finish before falling back to embed
                const delayMs =
                  finishedDirectIds.size >= directSourceIds.size ? 150 : 5000;
                autoSelectTimerRef.current = setTimeout(() => {
                  if (bestUnshieldedEmbed) {
                    commitAutoSelection(bestUnshieldedEmbed);
                  }
                }, delayMs);
              }
            } else if (!bestShieldedEmbed) {
              bestShieldedEmbed = result;
            }
          }

          // If all direct-capable extractors finished without finding a direct stream and we already have an embed ready, launch it promptly
          if (
            !hasAutoSelectedRef.current &&
            bestUnshieldedEmbed &&
            finishedDirectIds.size >= directSourceIds.size
          ) {
            commitAutoSelection(bestUnshieldedEmbed);
          }
        } else if (data.type === 'done') {
          setIsScanning(false);
          if (stepTimerRef.current) {
            clearInterval(stepTimerRef.current);
            stepTimerRef.current = null;
          }
          es.close();

          if (!hasAutoSelectedRef.current) {
            if (bestUnshieldedEmbed) {
              commitAutoSelection(bestUnshieldedEmbed);
            } else if (bestShieldedEmbed) {
              commitAutoSelection(bestShieldedEmbed);
            }
          }
        }
      } catch {
        // Ignore malformed SSE payload
      }
    };

    es.onerror = () => {
      setIsScanning(false);
      if (stepTimerRef.current) {
        clearInterval(stepTimerRef.current);
        stepTimerRef.current = null;
      }
      es.close();

      if (!hasAutoSelectedRef.current) {
        if (bestUnshieldedEmbed) {
          commitAutoSelection(bestUnshieldedEmbed);
        } else if (bestShieldedEmbed) {
          commitAutoSelection(bestShieldedEmbed);
        } else {
          setScanError('Source scanner connection interrupted.');
        }
      }
    };

    return () => {
      if (autoSelectTimerRef.current) {
        clearTimeout(autoSelectTimerRef.current);
        autoSelectTimerRef.current = null;
      }
      if (stepTimerRef.current) {
        clearInterval(stepTimerRef.current);
        stepTimerRef.current = null;
      }
      es.close();
    };
  }, [tmdbId, type, season, episode, enabled, scanTrigger]);

  const orderedResults = useMemo(() => {
    const indexById = new Map(sources.map((s, idx) => [s.id, idx]));
    const values = Object.values(resultsMap) as SourceScanResult[];
    return values.sort((a, b) => {
      const tierDiff = getTier(a) - getTier(b);
      if (tierDiff !== 0) return tierDiff;
      if (
        a.latencyMs !== undefined &&
        b.latencyMs !== undefined &&
        a.latencyMs !== b.latencyMs
      ) {
        return a.latencyMs - b.latencyMs;
      }
      return (indexById.get(a.sourceId) ?? 0) - (indexById.get(b.sourceId) ?? 0);
    });
  }, [resultsMap]);

  const availableCount = useMemo(
    () => orderedResults.filter((r) => r.status === 'available').length,
    [orderedResults]
  );

  const directCount = useMemo(
    () =>
      orderedResults.filter(
        (r) => r.status === 'available' && r.playbackMode === 'direct'
      ).length,
    [orderedResults]
  );

  const unavailableCount = useMemo(
    () => orderedResults.filter((r) => r.status === 'unavailable').length,
    [orderedResults]
  );

  return {
    resultsMap,
    orderedResults,
    isScanning,
    totalSources: sources.length,
    scannedCount,
    availableCount,
    directCount,
    unavailableCount,
    statusMessage,
    autoSelectedResult,
    scanError,
    rescan,
  };
}
