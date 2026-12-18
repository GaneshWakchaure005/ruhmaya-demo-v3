import {
  Activity, BookOpenText, ChartNoAxesCombined, CircleDollarSign, Database, FlaskConical,
  Layers3, LayoutGrid, ListFilter, MessageSquare
} from 'lucide-react';

export const navigation = [
  { label: 'Workspace', items: [
    { id: 'overview', label: 'Overview', icon: LayoutGrid, description: 'Monitor inference volume, cost, and service health.' },
    { id: 'test-chat', label: 'Test chat', icon: MessageSquare, description: 'Send messages through a configured PsetuP text tier.' },
    { id: 'requests', label: 'Inference logs', icon: ListFilter, description: 'Inspect requests, attempts, and retained payloads.' },
    { id: 'usage', label: 'Cost & usage', icon: ChartNoAxesCombined, description: 'Track request volume, tokens, and spend.' }
  ] },
  { label: 'Configuration', items: [
    { id: 'routes', label: 'Models & tiers', icon: Layers3, description: 'Discover models and map each capability to a tier.' },
    { id: 'prompts', label: 'Prompts', icon: BookOpenText, description: 'Manage reusable system prompt versions.' }
  ] },
  { label: 'Governance', items: [
    { id: 'budgets', label: 'Limits & capture', icon: CircleDollarSign, description: 'Review the monthly budget, rate limit, and capture policy.' },
    { id: 'evaluations', label: 'Evaluations', icon: FlaskConical, description: 'Compare model responses on a shared set of test cases.' },
    { id: 'storage', label: 'Storage', icon: Database, description: 'Inspect object storage and encrypted captures.' },
    { id: 'health', label: 'System health', icon: Activity, description: 'Check database, inference, and storage readiness.' }
  ] }
] as const;
export type Page = typeof navigation[number]['items'][number]['id'];
export const overviewPage = navigation[0].items[0];
export const configurationPages = new Set<Page>(['routes', 'prompts', 'budgets', 'test-chat']);

export function readLocation() {
  const [id, query] = window.location.hash.slice(1).split('?');
  return { id, query: new URLSearchParams(query) };
}
