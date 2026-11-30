import {readAnalysisLog} from './can/log-frames.mjs';
import {analyzeJ1939} from './can/j1939.mjs';

self.onmessage = async ({data}) => {
  const jobId = data.jobId;
  try {
    const parsed = await readAnalysisLog(data.file, {zlg: false});
    const result = analyzeJ1939(parsed.frames, {fdLines: parsed.fdLines});
    self.postMessage({type: 'done', jobId, result, fdLines: parsed.fdLines || [], format: parsed.format});
  } catch (error) {
    self.postMessage({type: 'error', jobId, message: error?.message || '解析失败'});
  }
};
