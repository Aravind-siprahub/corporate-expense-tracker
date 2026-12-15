import { z } from 'zod';

// ── Legacy starter demo schemas (still used by the starter mobile/api-client) ──
export const CreateUserSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  email: z.string().email('Invalid email address'),
});
export type CreateUser = z.infer<typeof CreateUserSchema>;

export const CreatePostSchema = z.object({
  title: z.string().min(1, 'Title is required'),
  content: z.string().optional(),
  authorId: z.number().int().positive('Author ID must be a positive integer'),
});
export type CreatePost = z.infer<typeof CreatePostSchema>;

export const UpdatePostSchema = z.object({
  title: z.string().min(1).optional(),
  content: z.string().optional(),
  published: z.boolean().optional(),
});
export type UpdatePost = z.infer<typeof UpdatePostSchema>;

// ── Family Expense Tracker ──
// Money is always integer paise (₹1 = 100 paise).
const paise = z.number().int().positive().max(2_000_000_000);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const DEFAULT_CATEGORIES = [
  'Food & Dining',
  'Groceries',
  'Rent & Housing',
  'Electricity & Bills',
  'Medical & Healthcare',
  'Entertainment',
  'Transport & Fuel',
  'Education',
  'Shopping',
  'Travel',
  'Insurance',
  'EMI & Loans',
  'Personal Expenses',
  'Others',
] as const;

export const PaymentMethodSchema =z.enum(['CASH', 'UPI', 'CARD', 'BANK_TRANSFER']);
export const IncomeTypeSchema = z.enum(['SALARY', 'OTHER']);

export const RegisterSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});
export const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1),
});
export const UpdateProfileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().toLowerCase().email().optional(),
  currentPassword: z.string().optional(),
  newPassword: z.string().min(8).max(128).optional(),
});

export const ForgotPasswordSchema = z.object({ email: z.string().trim().toLowerCase().email() });
export const ResetPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  code: z.string().trim().min(6).max(20),
  newPassword: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

// ── Organisation, roles, employees ──
export const OrgRoleSchema = z.enum(['EMPLOYEE', 'MANAGER', 'FINANCE_ADMIN']);

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** GSTIN: 15 characters, valid shape and valid check character (public algorithm, no policy involved). */
export function isValidGstin(value: string): boolean {
  const g = value.trim().toUpperCase();
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(g[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === g[14];
}
export const GstinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isValidGstin, { message: 'Enter a valid 15-character GSTIN' });

export const UpdateOrganizationSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    legalName: z.string().trim().min(2).max(160).nullable().optional(),
    gstin: GstinSchema.nullable().optional(),
    timezone: z.string().trim().min(3).max(60).optional(),
    autoApproveEnabled: z.boolean().optional(),
  })
  .strict();

export function settingsProfileInput(name: string, email: string, currentPassword: string, newPassword: string) {
  const input = UpdateProfileSchema.safeParse({
    name, email, ...(newPassword ? { currentPassword, newPassword } : {}),
  });
  if (!input.success) {
    const field = input.error.issues[0]?.path[0];
    if (field === 'name') throw new Error('Enter a name between 2 and 80 characters.');
    if (field === 'email') throw new Error('Enter a valid work email address.');
    throw new Error('Use 8 to 128 characters for your new password.');
  }
  if (newPassword && !currentPassword) throw new Error('Enter your current password to change it.');
  if (currentPassword && !newPassword) throw new Error('Enter a new password or clear the current password field.');
  return input.data;
}

export function settingsOrganisationInput(name: string, legalName: string, gstin: string) {
  const input = UpdateOrganizationSchema.safeParse({
    name, legalName: legalName.trim() || null, gstin: gstin.trim() || null,
  });
  if (!input.success) {
    const field = input.error.issues[0]?.path[0];
    if (field === 'name') throw new Error('Enter an organisation name between 2 and 120 characters.');
    if (field === 'legalName') throw new Error('Enter a registered name between 2 and 160 characters, or leave it blank.');
    throw new Error('Enter a valid 15-character GSTIN or leave it blank.');
  }
  return input.data;
}

/** How long receipt files and chat message contents are kept. null = keep (the company decides; nothing is assumed). */
export const UpdateRetentionSchema = z
  .object({
    receiptRetentionDays: z.number().int().min(30).max(3650).nullable().optional(),
    chatRetentionDays: z.number().int().min(30).max(3650).nullable().optional(),
  })
  .strict();

export const InviteSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    role: OrgRoleSchema.default('EMPLOYEE'),
    managerId: z.string().min(1).max(64).nullable().optional(),
  })
  .strict();

export const UpdateEmployeeSchema = z
  .object({
    role: OrgRoleSchema.optional(),
    managerId: z.string().min(1).max(64).nullable().optional(),
    departmentId: z.string().min(1).max(64).nullable().optional(),
    employeeCode: z.string().trim().min(1).max(40).nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });

export const WaiveViolationSchema = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
export const CreateDepartmentSchema = z.object({
  name: z.string().trim().min(1).max(100),
  costCentre: z.string().trim().min(1).max(50).nullable().optional(),
}).strict();
export const UpdateDepartmentSchema = CreateDepartmentSchema.partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });

// ── Corporate expenses ──
export const CorpPaymentMethodSchema = z.enum(['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'COMPANY_CARD', 'OTHER']);
export const ExpenseStatusSchema = z.enum([
  'DRAFT',
  'NEEDS_CONFIRMATION',
  'PENDING_APPROVAL',
  'PENDING_MANAGER_APPROVAL',
  'PENDING_FINANCE_APPROVAL',
  'NEEDS_CLARIFICATION',
  'APPROVED',
  'REJECTED',
  'WITHDRAWN',
]);
const taxMinor = z.number().int().min(0).max(2_000_000_000).nullable().optional();

const expenseFields = {
  merchant: z.string().trim().min(2, 'Enter the merchant').max(120),
  expenseDate: day,
  amountMinor: paise,
  paymentMethod: CorpPaymentMethodSchema,
  glAccountId: z.string().min(1).max(64).nullable().optional(),
  businessPurpose: z.string().trim().min(3, 'Enter the business purpose').max(300),
  projectRef: z.string().trim().min(1).max(80).nullable().optional(),
  supplierGstin: GstinSchema.nullable().optional(),
  invoiceNumber: z.string().trim().min(1).max(60).nullable().optional(),
  taxCgstMinor: taxMinor,
  taxSgstMinor: taxMinor,
  taxIgstMinor: taxMinor,
  taxTotalMinor: taxMinor,
};

/** Tax figures must be consistent. Returns a message, or null when fine. (GSTIN is NOT required: that is company policy.) */
export function taxProblem(v: {
  amountMinor?: number | null;
  taxCgstMinor?: number | null;
  taxSgstMinor?: number | null;
  taxIgstMinor?: number | null;
  taxTotalMinor?: number | null;
}): string | null {
  const { taxCgstMinor: c, taxSgstMinor: s, taxIgstMinor: i, taxTotalMinor: t } = v;
  if (i != null && (c != null || s != null)) return 'Use either CGST and SGST, or IGST, not both';
  const sum = (c ?? 0) + (s ?? 0) + (i ?? 0);
  const hasParts = c != null || s != null || i != null;
  if (hasParts && t != null && t !== sum) return 'Total tax must equal CGST + SGST + IGST';
  const total = t ?? (hasParts ? sum : null);
  if (total != null && v.amountMinor != null && total > v.amountMinor) return 'Tax cannot be more than the amount';
  return null;
}

export const CreateExpenseInputSchema = z
  .object({
    ...expenseFields,
    submit: z.boolean().optional(),
    requestId: z.string().regex(/^[a-zA-Z0-9_-]{16,80}$/).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const m = taxProblem(v);
    if (m) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['taxTotalMinor'], message: m });
  });

export const UpdateExpenseInputSchema = z
  .object(expenseFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });

export const ExpenseListQuerySchema = z.object({
  status: ExpenseStatusSchema.optional(),
  from: day.optional(),
  to: day.optional(),
  q: z.string().trim().max(100).optional(),
  scope: z.enum(['mine', 'all']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

// ── Chart of Accounts ──
export const AccountCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._-]{0,19}$/, 'Code: 1 to 20 letters, digits, dot, dash or underscore');
const accountFields = {
  code: AccountCodeSchema,
  name: z.string().trim().min(2, 'Enter a name').max(120),
  description: z.string().trim().min(1).max(300).nullable().optional(),
  parentId: z.string().min(1).max(64).nullable().optional(),
};
export const CreateAccountSchema = z.object(accountFields).strict();
export const UpdateAccountSchema = z
  .object({ ...accountFields, active: z.boolean().optional() })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });
// The JSON body limit is 100 KB, so the CSV text stays well below it.
export const ImportAccountsSchema = z.object({ csv: z.string().min(1).max(80_000) }).strict();
export const ACCOUNT_IMPORT_MAX_ROWS = 500;

// ── Expense policies ──
// The company decides every number. Nothing here has a default limit.
export const PolicyTypeSchema = z.enum([
  'PER_EXPENSE_LIMIT',
  'DAILY_LIMIT',
  'RECEIPT_REQUIRED_ABOVE',
  'GST_REQUIRED_ABOVE',
  'APPROVAL_THRESHOLD',
  'DUPLICATE_WINDOW',
]);
export type PolicyType = z.infer<typeof PolicyTypeSchema>;
export const PolicySeveritySchema = z.enum(['WARN', 'REQUIRE_REVIEW', 'BLOCK']);
export type PolicySeverity = z.infer<typeof PolicySeveritySchema>;

const rupeeMinor = z.number().int().min(1, 'Enter an amount above zero').max(2_000_000_000);
export const POLICY_PARAMS = {
  PER_EXPENSE_LIMIT: z.object({ maxAmountMinor: rupeeMinor }).strict(),
  DAILY_LIMIT: z.object({ maxAmountMinor: rupeeMinor }).strict(),
  RECEIPT_REQUIRED_ABOVE: z.object({ aboveMinor: rupeeMinor }).strict(),
  GST_REQUIRED_ABOVE: z.object({ aboveMinor: rupeeMinor }).strict(),
  APPROVAL_THRESHOLD: z.object({ aboveMinor: rupeeMinor }).strict(),
  DUPLICATE_WINDOW: z.object({ days: z.number().int().min(1).max(30) }).strict(),
} as const;

/** Validates the params for a rule type. Returns the cleaned params, or a message. */
export function checkPolicyParams(
  type: PolicyType,
  params: unknown,
): { ok: true; params: Record<string, number> } | { ok: false; message: string } {
  const r = POLICY_PARAMS[type].safeParse(params);
  if (r.success) return { ok: true, params: r.data as Record<string, number> };
  return { ok: false, message: r.error.issues.map((i) => `${i.path.join('.') || 'params'}: ${i.message}`).join('; ') };
}

const policyName = z.string().trim().min(2, 'Enter a name').max(120);
export const CreatePolicySchema = z
  .object({
    name: policyName,
    type: PolicyTypeSchema,
    params: z.record(z.string(), z.unknown()),
    severity: PolicySeveritySchema.optional(),
    glAccountId: z.string().min(1).max(64).nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const c = checkPolicyParams(v.type, v.params);
    if (!c.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['params'], message: c.message });
  });
export const UpdatePolicySchema = z
  .object({
    name: policyName,
    params: z.record(z.string(), z.unknown()),
    severity: PolicySeveritySchema,
    glAccountId: z.string().min(1).max(64).nullable(),
    active: z.boolean(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });
export const PreviewPolicySchema = z
  .object({
    amountMinor: paise,
    expenseDate: day,
    merchant: z.string().trim().max(120).optional(),
    glAccountId: z.string().min(1).max(64).nullable().optional(),
    supplierGstin: z.string().trim().max(15).nullable().optional(),
    receiptCount: z.number().int().min(0).max(20).optional(),
    // Include this person's real expenses (same-day total, similar expenses). Optional.
    submitterId: z.string().min(1).max(64).optional(),
    // Test just one rule, even an inactive one.
    ruleId: z.string().min(1).max(64).optional(),
  })
  .strict();

// ── Approvals ──
export const DecisionSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED', 'NEEDS_CLARIFICATION']),
    comment: z.string().trim().max(500).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const need = v.decision !== 'APPROVED';
    if (need && (v.comment ?? '').length < 3) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['comment'], message: 'Please write a short reason (at least 3 characters)' });
    }
  });
export const ApprovalQueueQuerySchema = z.object({
  view: z.enum(['pending', 'decided']).default('pending'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

// ── Reimbursements (Phase 16) ──
export const ReimbursementListQuerySchema = z.object({
  status: z.enum(['pending', 'reimbursed']).default('pending'),
  from: day.optional(),
  to: day.optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const MarkReimbursedSchema = z
  .object({
    reimbursedAt: day.optional(),
    reference: z.string().trim().min(2, 'Enter a payment or UTR reference').max(120),
  })
  .strict();

export const ReimbursementExportQuerySchema = z.object({
  status: z.enum(['pending', 'reimbursed', 'all']).default('reimbursed'),
  from: day.optional(),
  to: day.optional(),
  q: z.string().trim().max(100).optional(),
  format: z.enum(['standard', 'accounting']).default('standard'),
});

// ── Reports and Audit Log (Phase 17) ──
const MAX_REPORT_DAYS = 366;
function validateDateSpan(v: { from: string; to: string }, ctx: z.RefinementCtx) {
  if (v.from > v.to) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'End date must be on or after the start date' });
    return;
  }
  const start = new Date(`${v.from}T00:00:00.000Z`).getTime();
  const end = new Date(`${v.to}T00:00:00.000Z`).getTime();
  const spanDays = Math.round((end - start) / 86_400_000) + 1;
  if (spanDays > MAX_REPORT_DAYS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: `Choose a date range of up to ${MAX_REPORT_DAYS} days`,
    });
  }
}

export const ReportRangeQuerySchema = z
  .object({
    from: day,
    to: day,
  })
  .superRefine(validateDateSpan);

export const ReportTrendQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(24).default(6),
});

export const ReportKindSchema = z.enum(['expenses', 'gst', 'by-account', 'by-employee', 'by-department', 'violations']);
export type ReportKind = z.infer<typeof ReportKindSchema>;

export const ReportExportQuerySchema = z
  .object({
    report: ReportKindSchema.default('expenses'),
    from: day,
    to: day,
  })
  .superRefine(validateDateSpan);

export const AuditListQuerySchema = z.object({
  actorId: z.string().min(1).max(64).optional(),
  entityType: z.string().trim().min(1).max(40).optional(),
  action: z.string().trim().min(1).max(80).optional(),
  from: day.optional(),
  to: day.optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

// ── Receipts and AI extraction (Phase 9) ──
const confidence = z.number().min(0).max(1);

export const ReceiptExtractedFieldsSchema = z
  .object({
    merchant: z.string().trim().min(1).max(120).nullable(),
    expenseDate: day.nullable(),
    amountMinor: z.number().int().nullable(),
    currency: z.string().trim().toUpperCase().length(3).default('INR'),
    supplierGstin: z.string().trim().toUpperCase().max(20).nullable(),
    invoiceNumber: z.string().trim().min(1).max(60).nullable(),
    // Only when the receipt itself shows how it was paid. Optional so receipts read before this existed still load.
    paymentMethod: CorpPaymentMethodSchema.nullable().optional(),
    taxCgstMinor: z.number().int().min(0).max(2_000_000_000).nullable(),
    taxSgstMinor: z.number().int().min(0).max(2_000_000_000).nullable(),
    taxIgstMinor: z.number().int().min(0).max(2_000_000_000).nullable(),
    taxTotalMinor: z.number().int().min(0).max(2_000_000_000).nullable(),
    // The amount before tax, when the receipt prints it. Used only to check that the total adds up. Optional for older receipts.
    subtotalMinor: z.number().int().min(0).max(2_000_000_000).nullable().optional(),
  })
  .strict();
export type ReceiptExtractedFields = z.infer<typeof ReceiptExtractedFieldsSchema>;

export const ReceiptFieldConfidenceSchema = z
  .object({
    merchant: confidence,
    expenseDate: confidence,
    amountMinor: confidence,
    currency: confidence,
    supplierGstin: confidence,
    invoiceNumber: confidence,
    paymentMethod: confidence.optional(),
    taxCgstMinor: confidence,
    taxSgstMinor: confidence,
    taxIgstMinor: confidence,
    taxTotalMinor: confidence,
    subtotalMinor: confidence.optional(),
  })
  .strict();
export type ReceiptFieldConfidence = z.infer<typeof ReceiptFieldConfidenceSchema>;

export const SuggestedAccountSchema = z
  .object({
    code: z.string().trim().min(1).max(40),
    reason: z.string().trim().min(1).max(240),
    confidence,
  })
  .strict();
export type SuggestedAccount = z.infer<typeof SuggestedAccountSchema>;

export const ReceiptExtractionResultSchema = z
  .object({
    fields: ReceiptExtractedFieldsSchema,
    fieldConfidence: ReceiptFieldConfidenceSchema,
    overallConfidence: confidence,
    suggestedAccount: SuggestedAccountSchema.nullable(),
    flags: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
    usage: z
      .object({
        inputTokens: z.number().int().min(0),
        outputTokens: z.number().int().min(0),
      })
      .optional(),
  })
  .strict();
export type ReceiptExtractionResult = z.infer<typeof ReceiptExtractionResultSchema>;

export const ParsedExpenseTextSchema = z
  .object({
    amountMinor: z.number().int().positive().max(2_000_000_000).nullable(),
    currency: z.string().trim().toUpperCase().length(3).default('INR'),
    businessPurpose: z.string().trim().min(1).max(300).nullable(),
    categoryHint: z.string().trim().min(1).max(120).nullable(),
    merchant: z.string().trim().min(1).max(120).nullable(),
    expenseDate: day,
    suggestedAccount: SuggestedAccountSchema.nullable(),
    confidence,
    flags: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  })
  .strict();
export type ParsedExpenseText = z.infer<typeof ParsedExpenseTextSchema>;

export const CreateExpenseFromReceiptSchema = z
  .object({
    receiptId: z.string().trim().min(1).max(64),
    merchant: z.string().trim().min(2, 'Enter the merchant').max(120).optional(),
    expenseDate: day.optional(),
    amountMinor: paise.optional(),
    paymentMethod: CorpPaymentMethodSchema.optional(),
    glAccountId: z.string().min(1).max(64).nullable().optional(),
    businessPurpose: z.string().trim().min(3, 'Enter the business purpose').max(300).optional(),
    projectRef: z.string().trim().min(1).max(80).nullable().optional(),
    supplierGstin: GstinSchema.nullable().optional(),
    invoiceNumber: z.string().trim().min(1).max(60).nullable().optional(),
    taxCgstMinor: taxMinor,
    taxSgstMinor: taxMinor,
    taxIgstMinor: taxMinor,
    taxTotalMinor: taxMinor,
  })
  .strict()
  .superRefine((v, ctx) => {
    const m = taxProblem(v);
    if (m) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['taxTotalMinor'], message: m });
  });
export type CreateExpenseFromReceiptInput = z.infer<typeof CreateExpenseFromReceiptSchema>;

// Join an organisation with EITHER the verification code (typed by the person) OR the long token from the email link.
export const AcceptInviteSchema = z
  .object({
    token: z.string().trim().min(10).max(100).optional(),
    code: z.string().trim().min(6).max(20).optional(),
  })
  .strict()
  .refine((v) => !!v.token !== !!v.code, { message: 'Enter the verification code from your invite email' });

export const CreateCategorySchema = z.object({ name: z.string().trim().min(2).max(40) });

export const CreateExpenseSchema = z.object({
  amountPaise: paise,
  categoryId: z.string().min(1),
  date: day,
  paymentMethod: PaymentMethodSchema,
  // Optional saved card / bank account. Only valid with CARD / BANK_TRANSFER; null clears it.
  paymentMethodId: z.string().min(1).max(64).nullable().optional(),
  note: z.string().trim().max(200).optional(),
});
export const UpdateExpenseSchema = CreateExpenseSchema.partial();

// ── Saved payment methods (cards and bank accounts) ──
// Only the last 4 digits of a card are ever accepted: a full card number, CVV or PIN is rejected
// because unknown fields are not allowed (.strict()).
const lastFour = z.string().trim().regex(/^\d{4}$/, 'Enter exactly the last 4 digits');
// Spaces and hyphens a person may type are removed before checking: 9 to 18 digits.
const accountNumber = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^\d{9,18}$/, 'Account number must be 9 to 18 digits'));
const nickname = z.string().trim().min(2, 'Nickname must be at least 2 characters').max(40);

export const CreatePaymentMethodSchema = z
  .object({
    type: z.enum(['CARD', 'BANK']),
    nickname: nickname.optional(),
    cardType: z.enum(['CREDIT', 'DEBIT']).optional(),
    lastFour: lastFour.optional(),
    accountNumber: accountNumber.optional(),
    confirmAccountNumber: accountNumber.optional(),
    isDefault: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const need = (ok: boolean, path: string, message: string) => {
      if (!ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    };
    if (v.type === 'CARD') {
      need(!!v.nickname, 'nickname', 'Give the card a nickname, for example "HDFC Credit Card"');
      need(!!v.cardType, 'cardType', 'Choose Credit or Debit');
      need(!!v.lastFour, 'lastFour', 'Enter the last 4 digits');
      need(v.accountNumber === undefined && v.confirmAccountNumber === undefined, 'accountNumber', 'A card has no account number');
    } else {
      need(!!v.accountNumber, 'accountNumber', 'Enter the account number');
      need(!!v.confirmAccountNumber, 'confirmAccountNumber', 'Confirm the account number');
      need(v.accountNumber === v.confirmAccountNumber, 'confirmAccountNumber', 'Account numbers do not match');
      need(v.cardType === undefined && v.lastFour === undefined, 'cardType', 'A bank account has no card details');
    }
  });

export const UpdatePaymentMethodSchema = z
  .object({
    nickname: nickname.optional(),
    cardType: z.enum(['CREDIT', 'DEBIT']).optional(),
    lastFour: lastFour.optional(),
    accountNumber: accountNumber.optional(),
    confirmAccountNumber: accountNumber.optional(),
    isDefault: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.accountNumber !== undefined || v.confirmAccountNumber !== undefined) {
      if (v.accountNumber !== v.confirmAccountNumber) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['confirmAccountNumber'], message: 'Account numbers do not match' });
      }
    }
  });

/** Revealing a stored account number needs the user's password again. */
export const RevealPaymentMethodSchema = z.object({ password: z.string().min(1).max(128) }).strict();

export const CreateIncomeSchema = z.object({
  // Family member who earned it; defaults to the person recording it.
  userId: z.string().min(1).optional(),
  type: IncomeTypeSchema,
  amountPaise: paise,
  month,
  note: z.string().trim().max(200).optional(),
});
export const UpdateIncomeSchema = CreateIncomeSchema.partial();

export const SaveBudgetSchema = z.object({
  month,
  totalPaise: z.number().int().min(0).max(2_000_000_000).optional(),
  categories: z
    .array(
      z.object({
        categoryId: z.string().min(1),
        amountPaise: z.number().int().min(0).max(2_000_000_000),
      }),
    )
    .max(100)
    .default([]),
});

export const MonthQuerySchema = z.object({ month });
export const ExpenseQuerySchema = z.object({
  month: month.optional(),
  from: day.optional(),
  to: day.optional(),
  categoryId: z.string().optional(),
  userId: z.string().optional(),
  paymentMethod: PaymentMethodSchema.optional(),
  // One of the caller's own saved cards / bank accounts (other people's saved methods are private).
  paymentMethodId: z.string().min(1).max(64).optional(),
  q: z.string().trim().max(100).optional(),
  sortBy: z.enum(['date', 'amount']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
