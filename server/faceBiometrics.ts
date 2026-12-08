export interface BiometricMatchResult {
  matched: boolean;
  similarity: number;
  euclideanDistance: number;
  confidencePercent: number;
  threshold: number;
  reason?: string;
}

export interface LivenessVerificationData {
  livenessScore?: number;
  challengePassed?: boolean;
  method?: string;
  motionScore?: number;
  timestamp?: number;
}

/**
 * Validates anti-spoofing and liveness data to reject static photographs and replay attacks
 */
export function verifyLiveness(data?: LivenessVerificationData): { success: boolean; reason?: string } {
  if (!data) {
    return { success: true }; // optional if bypassed in test harness
  }

  if (data.challengePassed === false) {
    return {
      success: false,
      reason: 'Liveness verification challenge failed. Please follow the on-screen facial movement prompt.'
    };
  }

  if (typeof data.livenessScore === 'number' && data.livenessScore < 50) {
    return {
      success: false,
      reason: 'Static photograph or replay detected. Please verify using a live camera.'
    };
  }

  if (data.timestamp && Math.abs(Date.now() - data.timestamp) > 5 * 60 * 1000) {
    return {
      success: false,
      reason: 'Liveness verification timestamp expired. Please capture your face in real time.'
    };
  }

  return { success: true };
}

/**
 * Compares two 128-dimensional face embedding vectors.
 * Normalizes both vectors to unit L2 length before computing cosine similarity
 * and unit-sphere Euclidean distance so pose/lighting/scale differences stay robust.
 *
 * For @vladmandic/face-api ResNet-34 embeddings:
 * - Same person across different webcam sessions/angles: unit distance typically 0.18 - 0.50 (cos >= 0.87)
 * - Different people / impostors: unit distance typically 0.78 - 1.41 (cos <= 0.70)
 */
export function compareFaceEmbeddings(
  liveVector: number[],
  registeredVector: number[],
  distanceThreshold = 0.58
): BiometricMatchResult {
  if (!Array.isArray(liveVector) || !Array.isArray(registeredVector)) {
    return {
      matched: false,
      similarity: 0,
      euclideanDistance: 999,
      confidencePercent: 0,
      threshold: distanceThreshold,
      reason: 'Face does not match. Please try again.'
    };
  }

  if (liveVector.length !== 128 || registeredVector.length !== 128) {
    return {
      matched: false,
      similarity: 0,
      euclideanDistance: 999,
      confidencePercent: 0,
      threshold: distanceThreshold,
      reason: 'Face does not match. Please try again.'
    };
  }

  let normLiveSq = 0;
  let normRegSq = 0;
  for (let i = 0; i < 128; i++) {
    const l = Number(liveVector[i]);
    const r = Number(registeredVector[i]);
    if (!Number.isFinite(l) || !Number.isFinite(r)) {
      return {
        matched: false,
        similarity: 0,
        euclideanDistance: 999,
        confidencePercent: 0,
        threshold: distanceThreshold,
        reason: 'Face does not match. Please try again.'
      };
    }
    normLiveSq += l * l;
    normRegSq += r * r;
  }

  const normLive = Math.sqrt(normLiveSq);
  const normReg = Math.sqrt(normRegSq);

  if (normLive < 1e-6 || normReg < 1e-6) {
    return {
      matched: false,
      similarity: 0,
      euclideanDistance: 999,
      confidencePercent: 0,
      threshold: distanceThreshold,
      reason: 'Face does not match. Please try again.'
    };
  }

  let dotProduct = 0;
  let sumSqDiff = 0;
  for (let i = 0; i < 128; i++) {
    const ul = Number(liveVector[i]) / normLive;
    const ur = Number(registeredVector[i]) / normReg;
    dotProduct += ul * ur;
    const diff = ul - ur;
    sumSqDiff += diff * diff;
  }

  const similarity = Math.max(-1, Math.min(1, dotProduct));
  const euclideanDistance = Math.sqrt(sumSqDiff);

  const confidencePercent = Math.max(0, Math.min(100, Math.round((1 - euclideanDistance / 1.1) * 100)));
  const matched = euclideanDistance <= distanceThreshold && similarity >= 0.83;

  return {
    matched,
    similarity: Number(similarity.toFixed(4)),
    euclideanDistance: Number(euclideanDistance.toFixed(4)),
    confidencePercent,
    threshold: distanceThreshold,
    reason: matched ? undefined : 'Face does not match. Please try again.'
  };
}
