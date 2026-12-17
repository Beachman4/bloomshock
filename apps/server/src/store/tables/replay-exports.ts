import { table } from './definition.js';

export interface ReplayExportsRow {
  id: string;
  account_id: string;
  replay_id: string;
  share_code: string;
  strike_log: string;
  status: 'queued' | 'ready' | 'failed';
  created_at: number;
  completed_at: number | null;
  available_at: number;
  lease_token: string | null;
  attempts: number;
  download_url: string | null;
  error: string | null;
}

export interface ReplayExportUsageRow {
  account_id: string;
  day: number;
  count: number;
}

export const replayExportTables = {
  replay_exports: table<ReplayExportsRow>()({
    key: ['id'],
    columns: {
      id: { type: 's' },
      account_id: { type: 's', reference: ['accounts', 'id'] },
      replay_id: { type: 's' },
      share_code: { type: 's' },
      strike_log: { type: 's' },
      status: { type: 'replay_export_status', default: 'queued' },
      created_at: { type: 'n' },
      completed_at: { type: 'n', nullable: true },
      available_at: { type: 'n' },
      lease_token: { type: 's', nullable: true },
      attempts: { type: 'n', default: 0 },
      download_url: { type: 's', nullable: true },
      error: { type: 's', nullable: true },
    },
    unique: [{ columns: ['account_id', 'replay_id'] }, { columns: ['share_code'] }],
  }),
  replay_export_usage: table<ReplayExportUsageRow>()({
    key: ['account_id', 'day'],
    columns: {
      account_id: { type: 's', reference: ['accounts', 'id'] },
      day: { type: 'n' },
      count: { type: 'n' },
    },
  }),
};
