import { request, post } from '../api.js';
import { field, form, h } from '../dom.js';
import { say, state } from '../state.js';
import { section } from './shared.js';

export async function reportView() {
  const { entry } = await request('/api/my-appeal');
  const parts = [form('Report a fake or misleading offer', [
    field('Offer ID', 'offerId', { required: true, maxlength: 64, autocomplete: 'off' }),
    field('Reason and evidence', 'reason', { required: true, maxlength: 500, rows: 4 }, 'textarea'),
  ], async (fields, element) => {
    await post('/api/reports', fields);
    element.reset();
    say('Report filed for investigation. No blacklisting happens without admin review.');
  }, 'Submit report')];

  if (entry && entry.state === 'Active') {
    parts.push(form('Appeal your blacklisting', [
      field('Explanation', 'explanation', { required: true, maxlength: 500, rows: 4 }, 'textarea'),
    ], async (fields) => {
      await post('/api/appeals', fields);
      say('Appeal submitted.');
      await state.render({ moveFocus: true });
    }, 'Submit appeal'));
  } else if (entry && entry.state === 'Appealed') {
    parts.push(section('Appeal under review', h('p', {}, 'Your appeal has been sent to an administrator.')));
  }
  return parts;
}
