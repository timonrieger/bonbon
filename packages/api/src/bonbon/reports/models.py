from pydantic import BaseModel

from bonbon.receipts.models import Month

# Totals count receipts with status 'done' only, so duplicates and failed receipts are left out.
# A receipt without a recognized purchase date counts towards the month it was uploaded in.
# A receipt without a recognized total counts with the sum of its items.


class CategoryTotal(BaseModel):
    category: str
    total_rappen: int


class StoreTotal(BaseModel):
    # None for receipts whose store Textract didn't recognize. Stores without an amount are
    # left out.
    store: str | None
    total_rappen: int


class MonthlyReport(BaseModel):
    month: Month
    total_rappen: int
    # Every done receipt of the month, also those with nothing recognized.
    receipt_count: int
    # Month total minus the sum of all items: what by_category leaves out. Negative when the
    # items add up to more than the totals, e.g. because a discount wasn't recognized.
    unassigned_rappen: int
    previous_month_total_rappen: int
    # Largest total first.
    by_category: list[CategoryTotal]
    by_store: list[StoreTotal]


class MonthTotal(BaseModel):
    month: Month
    total_rappen: int


class SpendingTrend(BaseModel):
    # Oldest month first, ending with the current month; months without spending have 0.
    months: list[MonthTotal]
