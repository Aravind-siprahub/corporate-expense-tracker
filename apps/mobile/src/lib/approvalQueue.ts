import { queryOptions } from '@tanstack/react-query';
import { api } from './api';
import type { ApprovalQueuePage } from './types';

export function approvalQueueOptions(view: 'pending' | 'decided') {
  return queryOptions({
    queryKey: ['approvals', view],
    queryFn: () => api<ApprovalQueuePage>('GET', `/corp/approvals?view=${view}&limit=50`),
  });
}
