import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../../_lib/api';
import { EDITABLE, type ExpenseDetail } from '../../../../_lib/expense';
import { ExpenseForm, type ExpenseValues } from '../../../../_components/ExpenseForm';
import { Loading, Notice, PageHeader, Panel, btnGhost, useMe } from '../../../../_components/Shell';

export default function EditExpense() {
  const { id } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const q = useQuery({ queryKey: ['expense', id], queryFn: () => api<ExpenseDetail>('GET', `/corp/expenses/${id}`), retry: false });
  const save = useMutation({
    mutationFn: (v: { values: ExpenseValues; submit: boolean }) =>
      api('PATCH', `/corp/expenses/${id}`, v.values).then(() => (v.submit && q.data?.status === 'DRAFT' ? api('POST', `/corp/expenses/${id}/submit`) : null)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['expense', id] });
      qc.invalidateQueries({ queryKey: ['expenses'] });
      navigate(`/expenses/${id}`, { replace: true });
    },
  });

  if (q.isLoading) return <Loading />;
  const e = q.data;
  const mine = e && e.submitter.id === me.data?.organization?.memberId;
  if (q.error || !e || !mine || !EDITABLE.includes(e.status)) {
    return (
      <>
        <PageHeader title="Edit expense" />
        <Notice error={q.error ?? new Error('This expense cannot be edited.')} />
        <Link to={id ? `/expenses/${id}` : '/expenses'} className={btnGhost}>
          Back
        </Link>
      </>
    );
  }
  const submitted = e.status !== 'DRAFT';

  return (
    <>
      <PageHeader title="Edit expense" subtitle={submitted ? 'Changing the amount, date or merchant keeps this waiting for approval and is recorded in the history.' : undefined} />
      <Panel className="max-w-2xl">
        <ExpenseForm
          initial={e}
          allowDraft={!submitted}
          submitLabel={submitted ? 'Save changes' : 'Submit for approval'}
          busy={save.isPending}
          error={save.error}
          onSave={(values, submit) => save.mutate({ values, submit })}
          onCancel={() => navigate(`/expenses/${id}`)}
        />
      </Panel>
    </>
  );
}
