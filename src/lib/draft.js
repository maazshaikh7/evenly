// Hands a prepared expense (e.g. from the assistant) to the expense form.
let current = null;
export const setDraft = (groupId, draft) => { current = { groupId, draft }; };
export const peekDraft = (groupId) => (current?.groupId === groupId ? current.draft : null);
export const clearDraft = () => { current = null; };
