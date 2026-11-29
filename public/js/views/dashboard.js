import { request } from '../api.js';
import { h, table } from '../dom.js';
import { money } from '../state.js';
import { section } from './shared.js';

export async function dashboardView() {
  const { stats } = await request('/api/dashboard');
  return [section('Transparency dashboard',
    h('p', {}, 'Aggregates of verified offers only. Candidate details are not shown.'),
    table('Verified offer statistics by company and role',
      ['Company', 'Role', 'Offers', 'Average CTC', 'Min', 'Max'],
      stats.map((group) => [group.company, group.role, String(group.count),
        money.format(group.avg), money.format(group.min), money.format(group.max)])))];
}
