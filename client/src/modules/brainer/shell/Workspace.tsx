import { useEffect, useState } from 'react';
import type { Api } from '../api/client.js';
import { Pending } from '../../../shared/ui/Feedback.js';
import { ModelRoutesPage, PromptsPage } from '../features/configuration/index.js';
import { BudgetsPage, EvaluationsPage, StoragePage } from '../features/governance/index.js';
import { InferenceLogsPage, OverviewPage, SystemHealthPage, UsagePage } from '../features/monitoring/index.js';
import { TestChatPage } from '../features/testing/TestChatPage.js';
import { configurationPages, navigation, overviewPage, readLocation } from './navigation.js';
import { useConfiguration } from './useConfiguration.js';
import { WorkspaceLayout } from './WorkspaceLayout.js';

export function Workspace({ api }: { api: Api }) {
  const [current, setCurrent] = useState(readLocation);
  const configuration = useConfiguration(api);
  const { active, save } = configuration;
  const settings = active && { api, version: active, onSave: save };

  const currentPage = navigation.flatMap(group => [...group.items]).find(item => item.id === current.id) ?? overviewPage;

  useEffect(() => {
    const onChange = () => setCurrent(readLocation());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  useEffect(() => { document.title = currentPage.label + ' · PsetuP'; }, [currentPage]);

  function content() {
    switch (currentPage.id) {
      case 'overview': return <OverviewPage api={api}/>;
      case 'test-chat': return active && <TestChatPage key={current.query.toString()} api={api} configuration={active.value} initialTier={current.query.get('tier')}/>;
      case 'requests': return <InferenceLogsPage key={current.query.toString()} api={api} initialRequest={current.query.get('query') ?? undefined}/>;
      case 'usage': return <UsagePage api={api}/>;
      case 'routes': return settings && <ModelRoutesPage {...settings}/>;
      case 'prompts': return <PromptsPage api={api}/>;
      case 'budgets': return settings && <BudgetsPage {...settings}/>;
      case 'evaluations': return <EvaluationsPage api={api}/>;
      case 'storage': return <StoragePage api={api}/>;
      case 'health': return <SystemHealthPage api={api}/>;
    }
  }

  return <WorkspaceLayout currentPage={currentPage}>
    {configurationPages.has(currentPage.id) && <Pending loading={!active && configuration.loading} error={configuration.error}/>}
    {content()}
  </WorkspaceLayout>;
}
