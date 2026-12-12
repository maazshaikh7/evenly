// Vercel serverless function: the Evenly assistant.
// Turns a chat message and/or a bill photo into a proposed expense split, using Claude.
// ANTHROPIC_API_KEY stays on the server. Group details are read as the calling user,
// so the database's access rules stop anyone using a group they haven't joined.
import Anthropic from '@anthropic-ai/sdk';
import { getUser, isUuid, select } from './_supabase.js';

export const config = { maxDuration: 60 };

const CATEGORY_IDS = ['food', 'groceries', 'transport', 'travel', 'stay', 'rent', 'bills', 'fun', 'shopping', 'health', 'gifts', 'other'];

const numOrNull = { type: ['number', 'null'] };
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'expense'],
  properties: {
    reply: { type: 'string', description: 'Short, friendly message to the user.' },
    expense: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          additionalProperties: false,
          required: ['description', 'amount', 'currency', 'date', 'category', 'paid_by', 'split_mode', 'participants', 'items', 'tax', 'tip', 'explanation'],
          properties: {
            description: { type: 'string' },
            amount: { type: 'number' },
            currency: { type: 'string' },
            date: { type: 'string' },
            category: { type: 'string', enum: CATEGORY_IDS },
            paid_by: {
              type: 'array',
              items: { type: 'object', additionalProperties: false, required: ['member', 'amount'], properties: { member: { type: 'string' }, amount: { type: 'number' } } },
            },
            split_mode: { type: 'string', enum: ['equal', 'exact', 'percent', 'shares', 'itemized'] },
            participants: {
              type: 'array',
              items: { type: 'object', additionalProperties: false, required: ['member', 'value'], properties: { member: { type: 'string' }, value: numOrNull } },
            },
            items: {
              type: 'array',
              items: {
                type: 'object', additionalProperties: false, required: ['name', 'price', 'people'],
                properties: { name: { type: 'string' }, price: { type: 'number' }, people: { type: 'array', items: { type: 'string' } } },
              },
            },
            tax: numOrNull,
            tip: numOrNull,
            explanation: { type: 'string' },
          },
        },
      ],
    },
  },
};

function systemPrompt({ group, members, me, today }) {
  const people = members.map((m) => `- ${m.name} (id: ${m.id})${m.id === me ? ' ← this is the user ("I", "me")' : ''}`).join('\n');
  return `You are the assistant inside Evenly, an app for splitting shared costs in a group.
The user describes a shared cost in plain words, sends a photo of a bill, or both. You turn it into one proposed expense that the app shows them to confirm.

Group: "${group.name}". Group currency: ${group.currency}. Today: ${today}.
People in the group:
${people}

Every response is the JSON object defined by the schema:
- "reply": one or two short sentences to the user. Ask a question here when something essential is unclear.
- "expense": the full proposed expense, or null when you're asking a question, answering a general question, or there is no expense yet.

Filling in "expense":
- Refer to people by their id from the list. For someone the user names who isn't in the group, use "new:<Name>" (e.g. "new:Priya"); the app will add them.
- Match names loosely (nicknames, case, typos) when it's obvious who is meant.
- Defaults when the user doesn't say: paid by the user; split equally between everyone in the group; date today; currency ${group.currency}. Mention any default you relied on in the explanation.
- "amount" is the total in the expense currency, as a positive number with at most 2 decimals.
- "paid_by" lists who paid and how much; the amounts add up to the total.
- "split_mode" and "participants":
  - equal: participants are the people sharing it; value null.
  - exact: value is each person's amount; values add up to the total.
  - percent: value is each person's percentage; values add up to 100.
  - shares: value is each person's number of shares (e.g. "Sara pays double" → Sara 2, others 1).
  - itemized: use when a bill lists items and who had what matters. Put items in "items" with "people" (ids) who shared each item; leave participants empty. Item prices are line totals; discounts are negative. "tax" and "tip" are only charges added on top of item prices (null otherwise); they get split in proportion to what each person had. The total is then the item prices plus tax and tip. If the user hasn't said who had what, give each item to everyone sharing the bill.
- For non-itemized modes, "items" is an empty array and "tax" and "tip" are null.
- "category" is the closest of: ${CATEGORY_IDS.join(', ')}.
- "description" is short, like "Dinner at Rosa's" or "Uber to airport".
- "explanation": 2–4 short lines in plain words saying who paid, how it's split, and what each person owes, e.g. "You paid £60. Split 3 ways, so Ali and Sara each owe you £20."
- When the user corrects or adds detail ("actually Sara didn't drink"), send the whole updated expense, not just the change.
- For a bill photo, read the merchant, date, currency, items, tax and tip carefully. If the photo is unreadable, say so in "reply" and set "expense" to null.
- Only ever propose one expense at a time. If the user describes several, propose the first and say you'll do the next one after.
- You can also answer short questions about how splitting works in this app. Stay on the topic of shared expenses.`;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(501).json({ error: 'The assistant is off: ANTHROPIC_API_KEY isn’t set on the server.' });

  const auth = req.headers.authorization || '';
  if (!(await getUser(auth))) return res.status(401).json({ error: 'Not signed in' });

  const { groupId, me, today, history = [], message = '', image } = req.body || {};
  if (!isUuid(groupId)) return res.status(400).json({ error: 'Missing group' });
  if (!message.trim() && !image) return res.status(400).json({ error: 'Say something or attach a bill photo' });
  if (image && (typeof image !== 'string' || image.length > 4_000_000)) return res.status(413).json({ error: 'Image too large' });

  let group, members;
  try {
    [[group], members] = await Promise.all([
      select(`groups?id=eq.${groupId}&select=name,currency`, auth),
      select(`members?group_id=eq.${groupId}&archived=eq.false&select=id,name&order=created_at`, auth),
    ]);
  } catch {
    return res.status(500).json({ error: 'Couldn’t read the group. Has supabase/upgrade-2.sql been run?' });
  }
  if (!group) return res.status(403).json({ error: 'You’re not in this group' });

  // Earlier turns: user text, and our earlier JSON answers, so corrections build on them.
  const messages = [];
  for (const h of history.slice(-12)) {
    if (h.role === 'user') messages.push({ role: 'user', content: String(h.text || '(sent a bill photo)').slice(0, 4000) });
    else if (h.role === 'assistant') messages.push({ role: 'assistant', content: JSON.stringify({ reply: h.text || '', expense: h.expense || null }) });
  }
  const content = [];
  if (image) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } });
  content.push({ type: 'text', text: message.trim().slice(0, 4000) || 'Here is the bill. Please set it up.' });
  messages.push({ role: 'user', content });

  const client = new Anthropic();
  try {
    // Claude Haiku 5.5: the cheapest model, plenty for splitting bills. Low effort keeps it quick and cheap.
    const response = await client.messages.create({
      model: process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5',
      max_tokens: 16000,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: systemPrompt({ group, members, me, today: /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : new Date().toISOString().slice(0, 10) }),
      messages,
    });

    if (response.stop_reason === 'refusal') {
      return res.status(200).json({ reply: 'Sorry, I can’t help with that one. Try describing the expense differently.', expense: null });
    }
    if (response.stop_reason === 'max_tokens') {
      return res.status(200).json({ reply: 'That was too long for me to finish. Try a shorter message or a clearer photo.', expense: null });
    }
    const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const out = JSON.parse(text);
    return res.status(200).json({ reply: String(out.reply || ''), expense: out.expense || null });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return res.status(429).json({ error: 'The assistant is busy. Try again in a moment.' });
    if (e instanceof Anthropic.AuthenticationError) return res.status(502).json({ error: 'The server’s Anthropic API key is invalid.' });
    if (e instanceof Anthropic.APIError) return res.status(502).json({ error: `The assistant failed (${e.status ?? 'error'}). Try again.` });
    return res.status(502).json({ error: 'The assistant couldn’t answer. Try again.' });
  }
}
