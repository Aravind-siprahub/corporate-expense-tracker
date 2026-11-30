import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../_lib/api';
import type { ExpenseRow } from '../../../_lib/expense';
import { ExpenseForm, type ExpenseValues } from '../../../_components/ExpenseForm';
import { PageHeader, Panel } from '../../../_components/Shell';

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
        <ExpenseForm
          busy={create.isPending}
          error={create.error}
          onSave={(values, submit) => create.mutate({ values, submit })}
          onCancel={() => navigate('/expenses')}
        />
      </Panel>
    </>
  );
}
