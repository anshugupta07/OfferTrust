import { request, post } from '../api.js';
import { act, h, table } from '../dom.js';
import { say } from '../state.js';
import { section } from './shared.js';

export async function adminReviewView() {
  const [{ organizations }, { reports }, { appeals }] = await Promise.all([
    request('/api/admin/organizations'), request('/api/admin/reports'), request('/api/admin/appeals'),
  ]);
  return [
    section('Company representatives to verify', table('Unverified company representatives',
      ['Name', 'Email', 'Company', 'Action'],
      organizations.map((user) => [user.name, user.email, user.company,
        act('Verify organization', () => post(`/api/admin/organizations/${user.id}/verify`), false, user.company)]))),
    section('Fraud reports', table('Open fraud reports', ['ID', 'Offer', 'Subject', 'Reason', 'Decision'],
      reports.map((report) => [report.id, report.offerId, report.subject, report.reason,
        h('div', { class: 'row-actions' },
          act('Blacklist', () => post(`/api/admin/reports/${report.id}/decision`, { decision: 'blacklist' }), false, report.subject),
          act('Dismiss', () => post(`/api/admin/reports/${report.id}/decision`, { decision: 'dismiss' }), true, report.subject))]))),
    section('Appeals', table('Pending blacklist appeals', ['Email', 'Explanation', 'Decision'],
      appeals.map((appeal) => [appeal.email, appeal.appeal,
        h('div', { class: 'row-actions' },
          act('Lift blacklist', () => post(`/api/admin/appeals/${appeal.id}/decision`, { decision: 'lift' }), false, appeal.email),
          act('Uphold', () => post(`/api/admin/appeals/${appeal.id}/decision`, { decision: 'uphold' }), true, appeal.email))]))),
    section('Audit trail', act('Verify chain integrity', async () => {
      const result = await request('/api/admin/audit/verify');
      say(result.valid ? `Audit chain intact (${result.entries} entries).` : 'Audit chain TAMPERED.', !result.valid);
    }, true)),
  ];
}
