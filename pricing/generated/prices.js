// Generated from pricing/costs.yaml by `npm run pricing`. Do not edit.
export const PRICE_TABLE = {
  "version": 1,
  "operator": "notjustme.us",
  "platform": "Cloudflare Workers (Workers Paid)",
  "generated_from": "pricing/costs.yaml",
  "min_margin": 0.15,
  "max_margin": 0.5,
  "kept_factor": 0.92,
  "skus": {
    "secret_year": {
      "description": "Keep one secret for a year",
      "unit": "secret-year",
      "charge": "rent",
      "price_microdollars": 170000,
      "cost_nanodollars": 83300000,
      "components_nanodollars": {
        "worker_request": 1200000,
        "do_request": 1500000,
        "do_duration": 700000,
        "cpu": 800000,
        "do_rows_written": 66000000,
        "do_storage": 12000000,
        "tally_settlement": 1100000
      },
      "margin": 0.4674
    },
    "secret_use": {
      "description": "Use one secret more than its year covers (another 3,000 changes or 60,000 reads)",
      "unit": "block",
      "charge": "action",
      "price_microdollars": 170000,
      "cost_nanodollars": 82200000,
      "components_nanodollars": {
        "worker_request": 1200000,
        "do_request": 1500000,
        "do_duration": 700000,
        "cpu": 800000,
        "do_rows_written": 66000000,
        "do_storage": 12000000
      },
      "margin": 0.4744
    },
    "notice": {
      "description": "Send one notice to one browser or phone",
      "unit": "notice",
      "charge": "action",
      "price_microdollars": 19,
      "cost_nanodollars": 8950,
      "components_nanodollars": {
        "worker_request": 600,
        "do_request": 750,
        "do_duration": 400,
        "cpu": 200,
        "do_rows_written": 7000
      },
      "margin": 0.488
    },
    "email_notice": {
      "description": "Send one notice by email",
      "unit": "email",
      "charge": "action",
      "price_microdollars": 219,
      "cost_nanodollars": 108950,
      "components_nanodollars": {
        "worker_request": 600,
        "do_request": 750,
        "do_duration": 400,
        "cpu": 200,
        "do_rows_written": 7000,
        "ses_email": 100000
      },
      "margin": 0.4593
    },
    "document_mb_year": {
      "description": "Keep one megabyte of a document for a year",
      "unit": "MB-year",
      "charge": "rent",
      "price_microdollars": 759,
      "cost_nanodollars": 374300,
      "components_nanodollars": {
        "r2_storage": 180000,
        "r2_class_a": 4500,
        "r2_class_b": 36000,
        "worker_request": 30300,
        "do_request": 45500,
        "do_duration": 30000,
        "cpu": 40000,
        "do_rows_written": 8000
      },
      "margin": 0.464
    }
  },
  "fixed_costs_monthly_microdollars": {
    "cloudflare_vault_account": 5000000,
    "cloudflare_witness_account": 5000000,
    "domain": 750000,
    "apple_developer": 0
  }
};
