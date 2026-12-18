const channelName = 'ruhmaya-thread-assignments';
const assignments = new EventTarget();

export function invalidateThreadAssignment(clientId: string) {
  const change = { clientId };
  assignments.dispatchEvent(new CustomEvent('change', { detail: change }));
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(channelName);
  channel.postMessage(change);
  channel.close();
}

export function onThreadAssignmentChange(clientId: string, callback: () => void) {
  const onChange = (event: Event) => {
    if ((event as CustomEvent<{ clientId: string }>).detail?.clientId === clientId) callback();
  };
  assignments.addEventListener('change', onChange);
  const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(channelName);
  if (channel) channel.onmessage = (event: MessageEvent<{ clientId: string }>) => {
    if (event.data?.clientId === clientId) callback();
  };
  return () => {
    assignments.removeEventListener('change', onChange);
    channel?.close();
  };
}
