import { useState } from 'react';
import type { Api } from '../api/client.js';
import type { Configuration, Version } from '../api/models.js';
import { useData } from '../api/useData.js';

export function useConfiguration(api: Api) {
  const configuration = useData<Version>(api, '/configuration');
  const [written, setVersion] = useState<Version>();
  const active = written ?? configuration.data;

  async function save(config: Configuration) {
    if (!active) throw new Error('Configuration could not be loaded.');
    try {
      const updated = await api<Version>('/configuration', {
        method: 'PUT',
        body: { expectedVersion: active._id, configuration: config }
      });
      setVersion(updated);
      return updated;
    } catch (error) {
      setVersion(undefined);
      configuration.reload();
      throw error;
    }
  }

  return { active, loading: configuration.loading, error: configuration.error, save, setVersion };
}
