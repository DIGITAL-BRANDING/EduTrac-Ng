# School finance setup

## Deployment

1. Run `supabase/migrations/0005_school_finance.sql` in the target Supabase SQL Editor. The existing EduTrac tables and earlier migrations must already be present.
2. Deploy the server to Railway and the client to Cloudflare.
3. Configure Railway variables for the target environment.
   - `PAYSTACK_SCHOOL_KEYS` is a JSON object mapping each school UUID to that school's Paystack secret key. Example shape `{"school-uuid":"sk_live_..."}`.
   - `PAYSTACK_MODE` defaults to `live`. Use `test` only with a separate staging database and test keys.
   - `CLIENT_PUBLIC_URL` is the frontend origin, such as `https://edutrac.k-tech.com.ng`. It defaults to that address.

Each school's checkout uses its configured Paystack account. Online checkout is unavailable for schools without a matching key. The API initializes and verifies transactions using Paystack's [payment flow](https://paystack.com/docs/payments/accept-payments/). A background task rechecks pending checkouts for up to seven days. Finance staff can also check a reference under Payroll → Fee reconciliation.

## Fees

Students open Fees in their student portal. Parents open Fees and select a linked child. Choose the period, fee and amount, then enter the payer email to open Paystack. A confirmed payment appears in history with a printable receipt. The school can allocate older payments lacking a period or fee from Fee reconciliation. New checkout is paused for that student while unallocated payments exist.

Class-specific fees use the student's enrollment for the selected period. Set up the fee types and enrollments before collecting fees.

## Payroll

An administrator, accountant or bursary officer opens Payroll. Set each staff member's base salary, allowances and deductions. Generate a monthly draft and review the net amounts. Discard a draft to regenerate it after changing profiles. Approval makes the payslips available in My payslips.

The school makes salary transfers using its existing banking process, then records each transfer reference in the approved run. EduTrac records payment status and provides printable payslips. It does not initiate bank transfers or calculate statutory deductions automatically. Enter the deductions determined by the school's payroll office.
