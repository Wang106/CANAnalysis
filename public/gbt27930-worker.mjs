import {readAnalysisLog} from './can/log-frames.mjs';
import {buildReplay} from './can/gbt27930-replay.mjs';

self.onmessage = async ({data}) => {
  const jobId = data.jobId;
  try {
    const parsed = await readAnalysisLog(data.file, {zlg: true});
    const replay = buildReplay(parsed.frames);
    replay.skipped = parsed.skipped || [];
    self.postMessage({
      type: 'done',
      jobId,
      format: parsed.format,
      header: !!parsed.header,
      unitNote: parsed.unitNote || '',
      fdLines: parsed.fdLines || [],
      frameCount: parsed.frames.length,
      replay,
    });
  } catch (error) {
    self.postMessage({type: 'error', jobId, message: error?.message || '解析失败'});
  }
};
