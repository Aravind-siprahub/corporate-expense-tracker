# AI Receipt Extraction Evaluation (`scripts/extraction-eval.ts`)

This guide explains how to run the offline receipt extraction and categorisation evaluation harness described in **Section 18.4** of `Corporate_Expense_Tracker_PRD.md`.

> **Privacy & Security Rule:** Never commit real employee receipts or personal data to git. Store evaluation images and ground-truth CSV files inside `.local/eval/` (which is git-ignored).

---

## 1. Prepare the Evaluation Folder and Ground-Truth CSV

Create a local folder (for example `.local/eval/receipts`) containing consented, anonymised receipt files (`.jpg`, `.png`, `.webp`, or `.pdf` up to 5 pages and 10 MB).

Create a ground-truth CSV file (for example `.local/eval/ground-truth.csv`) recorded by finance before running the model, with the following columns:

```csv
file,merchant,date,amount,gstin,account_code
receipt-01.jpg,Aroma Fine Dining,2026-11-29,1180.00,27AAPFU0939F1ZV,6200
receipt-02.png,Metro Taxi Service,2026-11-29,450.00,,6100
```

- **`file`**: filename inside the `--dir` folder.
- **`merchant`**: expected merchant name.
- **`date`**: expected date in `YYYY-MM-DD`.
- **`amount`**: expected total in rupees (e.g. `1180.00`), or integer paise if you pass `--unit paise`.
- **`gstin`**: expected 15-character supplier GSTIN (leave blank if none on the receipt).
- **`account_code`**: expected Chart of Accounts code (leave blank to skip account accuracy for that row).

### Custom Chart of Accounts (Optional)

By default, the script uses a standard 4-account chart (`6100` Travel, `6200` Meals, `6300` Lodging, `6400` Office & Software). To evaluate against your organisation's exact accounts, pass `--accounts .local/eval/accounts.json` containing:

```json
[
  { "code": "6100", "name": "Travel & Conveyance", "description": "Taxis, Uber, Ola, flights, trains, fuel" },
  { "code": "6200", "name": "Meals & Entertainment", "description": "Client meals, restaurants, cafes, team lunch" }
]
```

---

## 2. Run the Evaluation

### With the deterministic `fake` provider (no API key required)

```bash
AI_PROVIDER=fake npx dotenv -e .env -- npx tsx scripts/extraction-eval.ts \
  --dir .local/eval/receipts \
  --csv .local/eval/ground-truth.csv
```

### With the `claude` provider (Anthropic Vision API)

Set `AI_PROVIDER=claude`, `ANTHROPIC_API_KEY=<your-key>`, and `AI_MODEL=<model-id>` in `.env`, then run:

```bash
npx dotenv -e .env -- npx tsx scripts/extraction-eval.ts \
  --dir .local/eval/receipts \
  --csv .local/eval/ground-truth.csv
```

---

## 3. Output Metrics

For each receipt, the script prints:
- Per-field pass/miss (`merchant`, `date`, `amount`, `gstin`, `account`)
- Wall-clock time in milliseconds
- Input and output token counts (when reported by the provider)

At the end of the run, it prints a summary table with overall per-field accuracy percentages, average latency per receipt, and average token usage per receipt so management can compare against the POC targets in PRD Section 18.3 (≥95% amount, ≥95% date, ≥90% merchant, ≥90% GSTIN, ≥75% GL account suggestion).
