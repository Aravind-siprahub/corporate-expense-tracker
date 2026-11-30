import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../../_lib/api';
import type { ExpenseRow } from '../../../_lib/expense';
import { ExpenseForm, type ExpenseValues } from '../../../_components/ExpenseForm';
import { PageHeader, Panel } from '../../../_components/Shell';
import { ViolationList } from '../../../_components/Violations';

export default function NewExpense() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: (v: { values: ExpenseValues; submit: boolean }) =>
      api<ExpenseRow>('POST', '/corp/expenses', { ...v.values, submit: v.submit }),
    onSuccess: (e) => {
      qc.invalidateQueries({ queryKey: ['expenses'] });
      navigate(`/expenses/${e.id}`, { replace: true });
    },
  });

  return (
    <>
      <PageHeader title="Add expense" subtitle="Enter the details of a business expense" />
      <Panel className="max-w-2xl">
        {create.error instanceof ApiError && create.error.data?.details?.violations && (
          <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4">
            <p className="mb-2 text-sm font-medium text-rose-800">This could not be submitted. Fix it, or save it as a draft.</p>
            <ViolationList items={create.error.data.details.violations} />
          </div>
        )}
        <ExpenseForm
          busy={create.isPending}
          error={create.error instanceof ApiError && create.error.data?.details?.violations ? null : create.error}
          onSave={(values, submit) => create.mutate({ values, submit })}
          onCancel={() => navigate('/expenses')}
        />
      </Panel>
    </>
  );
}
