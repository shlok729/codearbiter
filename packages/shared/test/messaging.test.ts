import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { JudgeJob, judgeJobId } from '../src/index.ts';

describe('judge jobs', () => {
  const ids = {
    submissionId: randomUUID(),
    judgeRunId: randomUUID(),
    outboxEventId: randomUUID(),
  };

  it('carry identifiers and nothing else', () => {
    expect(JudgeJob.parse(ids)).toEqual(ids);
    expect(JudgeJob.safeParse({ ...ids, sourceCode: 'x' }).success).toBe(false);
    expect(JudgeJob.safeParse({ ...ids, judgeRunId: '1; DROP TABLE' }).success).toBe(false);
  });

  it('have an ID that BullMQ accepts', () => {
    const id = judgeJobId(ids.judgeRunId, ids.outboxEventId);
    expect(id).toBe(`${ids.judgeRunId}_${ids.outboxEventId}`);
    expect(id).not.toContain(':');
  });
});
