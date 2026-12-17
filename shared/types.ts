export type UserRole =
  | 'SUPER_ADMIN'
  | 'ADMINISTRATOR'
  | 'BOOKING_MANAGER'
  | 'ACCOUNTS_MANAGER'
  | 'STAFF';

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Super Admin',
  ADMINISTRATOR: 'Administrator',
  BOOKING_MANAGER: 'Booking Manager',
  ACCOUNTS_MANAGER: 'Accounts Manager',
  STAFF: 'Staff',
};

export type PermissionKey =
  | 'viewDashboard'
  | 'manageVenueBookings'
  | 'manageHomestayBookings'
  | 'setPrices'
  | 'manageProperties'
  | 'viewCalendar'
  | 'viewCustomers'
  | 'viewCustomerContact'
  | 'manageCustomers'
  | 'viewPayments'
  | 'managePayments'
  | 'issueRefunds'
  | 'viewExpenses'
  | 'manageExpenses'
  | 'viewProfitability'
  | 'viewReports'
  | 'exportReports'
  | 'manageStaff'
  | 'viewActivityLogs'
  | 'manageSettings';

export const ALL_PERMISSIONS: { key: PermissionKey; label: string; description: string }[] = [
  { key: 'viewDashboard', label: 'View Dashboard & KPIs', description: 'Access executive metrics and charts' },
  { key: 'manageVenueBookings', label: 'Manage Venue Bookings', description: 'Create, edit, reschedule, and cancel venue bookings' },
  { key: 'manageHomestayBookings', label: 'Manage Homestay Bookings', description: 'Create, edit, check-in, check-out, and cancel homestay stays' },
  { key: 'setPrices', label: 'Set Prices & Discounts', description: 'Change agreed prices and give discounts; without this, bookings use the calculated price' },
  { key: 'manageProperties', label: 'Manage Properties & Rooms', description: 'Add/edit venues, homestay properties, rooms, and categories' },
  { key: 'viewCalendar', label: 'View Booking Calendar', description: 'Access unified and homestay availability calendars' },
  { key: 'viewCustomers', label: 'View Customers', description: 'View customer directory and booking history' },
  { key: 'viewCustomerContact', label: 'View Sensitive Contact Info', description: 'View unmasked customer phone numbers, emails, and addresses' },
  { key: 'manageCustomers', label: 'Manage Customers', description: 'Create and edit customer records and notes' },
  { key: 'viewPayments', label: 'View Payments Ledger', description: 'Access payment records and balances' },
  { key: 'managePayments', label: 'Record Payments', description: 'Record booking instalments and print receipts' },
  { key: 'issueRefunds', label: 'Issue Refunds', description: 'Record refunds against bookings' },
  { key: 'viewExpenses', label: 'View Expenses', description: 'View operational and booking expenses' },
  { key: 'manageExpenses', label: 'Manage Expenses', description: 'Add, edit, and delete expense records' },
  { key: 'viewProfitability', label: 'View Profitability Ledger', description: 'Access venue, homestay, and property net profit reports' },
  { key: 'viewReports', label: 'View Reports', description: 'Preview operational and financial reports' },
  { key: 'exportReports', label: 'Export PDF & Excel', description: 'Download formatted PDF and XLSX exports' },
  { key: 'manageStaff', label: 'Manage Staff & Roles', description: 'Create staff users, reset passwords, and update statuses' },
  { key: 'viewActivityLogs', label: 'View Activity Logs', description: 'Inspect full audit trail of actions' },
  { key: 'manageSettings', label: 'Manage System Settings', description: 'Configure slot timings, policies, and role permissions' },
];

export type RolePermissionsMatrix = Record<UserRole, Record<PermissionKey, boolean>>;

export const DEFAULT_ROLE_PERMISSIONS: RolePermissionsMatrix = {
  SUPER_ADMIN: {
    viewDashboard: true,
    manageVenueBookings: true,
    manageHomestayBookings: true,
    setPrices: true,
    manageProperties: true,
    viewCalendar: true,
    viewCustomers: true,
    viewCustomerContact: true,
    manageCustomers: true,
    viewPayments: true,
    managePayments: true,
    issueRefunds: true,
    viewExpenses: true,
    manageExpenses: true,
    viewProfitability: true,
    viewReports: true,
    exportReports: true,
    manageStaff: true,
    viewActivityLogs: true,
    manageSettings: true,
  },
  ADMINISTRATOR: {
    viewDashboard: true,
    manageVenueBookings: true,
    manageHomestayBookings: true,
    setPrices: true,
    manageProperties: true,
    viewCalendar: true,
    viewCustomers: true,
    viewCustomerContact: true,
    manageCustomers: true,
    viewPayments: true,
    managePayments: true,
    issueRefunds: true,
    viewExpenses: true,
    manageExpenses: true,
    viewProfitability: true,
    viewReports: true,
    exportReports: true,
    manageStaff: true,
    viewActivityLogs: true,
    manageSettings: true,
  },
  BOOKING_MANAGER: {
    viewDashboard: true,
    manageVenueBookings: true,
    manageHomestayBookings: true,
    setPrices: true,
    manageProperties: true,
    viewCalendar: true,
    viewCustomers: true,
    viewCustomerContact: true,
    manageCustomers: true,
    viewPayments: true,
    managePayments: true,
    issueRefunds: false,
    viewExpenses: false,
    manageExpenses: false,
    viewProfitability: false,
    viewReports: true,
    exportReports: true,
    manageStaff: false,
    viewActivityLogs: false,
    manageSettings: false,
  },
  ACCOUNTS_MANAGER: {
    viewDashboard: true,
    manageVenueBookings: false,
    manageHomestayBookings: false,
    setPrices: false,
    manageProperties: false,
    viewCalendar: true,
    viewCustomers: true,
    viewCustomerContact: true,
    manageCustomers: false,
    viewPayments: true,
    managePayments: true,
    issueRefunds: true,
    viewExpenses: true,
    manageExpenses: true,
    viewProfitability: true,
    viewReports: true,
    exportReports: true,
    manageStaff: false,
    viewActivityLogs: true,
    manageSettings: false,
  },
  STAFF: {
    viewDashboard: true,
    manageVenueBookings: false,
    manageHomestayBookings: true,
    setPrices: false,
    manageProperties: false,
    viewCalendar: true,
    viewCustomers: true,
    viewCustomerContact: false,
    manageCustomers: false,
    viewPayments: false,
    managePayments: false,
    issueRefunds: false,
    viewExpenses: false,
    manageExpenses: false,
    viewProfitability: false,
    viewReports: false,
    exportReports: false,
    manageStaff: false,
    viewActivityLogs: false,
    manageSettings: false,
  },
};

export type VenueBookingType = 'HALF_DAY' | 'FULL_DAY';
export type VenueSlot = 'MORNING' | 'EVENING' | 'FULL_DAY';
export type VenueBookingStatus = 'CONFIRMED' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';

export type HomestayBookingStatus =
  | 'CONFIRMED'
  | 'UPCOMING'
  | 'CHECKED_IN'
  | 'CHECKED_OUT'
  | 'CANCELLED'
  | 'NO_SHOW';

export type PaymentStatus = 'UNPAID' | 'PARTIALLY_PAID' | 'FULLY_PAID' | 'REFUNDED' | 'REFUND_DUE';

export type PaymentMethod = 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CARD' | 'OTHER';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  UPI: 'UPI',
  BANK_TRANSFER: 'Bank Transfer',
  CARD: 'Card',
  OTHER: 'Other',
};

export type ExpenseCategory =
  | 'STAFF'
  | 'CLEANING'
  | 'MAINTENANCE'
  | 'ELECTRICITY'
  | 'WATER'
  | 'DECORATION'
  | 'LAUNDRY'
  | 'HOUSEKEEPING'
  | 'REPAIRS'
  | 'PROPERTY_OPERATIONS'
  | 'OTHER';

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  STAFF: 'Staff',
  CLEANING: 'Cleaning',
  MAINTENANCE: 'Maintenance',
  ELECTRICITY: 'Electricity',
  WATER: 'Water',
  DECORATION: 'Decoration',
  LAUNDRY: 'Laundry',
  HOUSEKEEPING: 'Housekeeping',
  REPAIRS: 'Repairs',
  PROPERTY_OPERATIONS: 'Property Operations',
  OTHER: 'Other',
};

export type ExpenseScope =
  | 'VENUE_BOOKING'
  | 'HOMESTAY_BOOKING'
  | 'PROPERTY'
  | 'VENUE'
  | 'GENERAL';

export const EXPENSE_SCOPE_LABELS: Record<ExpenseScope, string> = {
  VENUE_BOOKING: 'Venue Booking',
  HOMESTAY_BOOKING: 'Homestay Booking',
  PROPERTY: 'Individual Property',
  VENUE: 'Venue Operations',
  GENERAL: 'General Business Operations',
};

export type ReportType =
  | 'daily_bookings'
  | 'weekly_bookings'
  | 'monthly_bookings'
  | 'venue_half_vs_full'
  | 'venue_morning_vs_evening'
  | 'homestay_occupancy'
  | 'room_wise_revenue'
  | 'property_wise_revenue'
  | 'customer_booking_history'
  | 'outstanding_payments'
  | 'payment_collection_history'
  | 'expenses'
  | 'net_profit'
  | 'cancelled_bookings';

export interface SystemSettings {
  business: {
    businessName: string;
    tagline: string;
    address: string;
    phone: string;
    email: string;
    gstNumber: string;
    currencySymbol: string;
    currencyCode: string;
    invoiceFooter: string;
  };
  venueSlots: {
    morningStart: string;
    morningEnd: string;
    eveningStart: string;
    eveningEnd: string;
    fullDayStart: string;
    fullDayEnd: string;
    releaseNoShowSlot: boolean;
  };
  homestayPolicy: {
    defaultCheckInTime: string;
    defaultCheckOutTime: string;
    allowSameDayTurnover: boolean;
    weekendDays: number[]; // 0=Sun..6=Sat
  };
  noShowPolicy: {
    /** What a no-show customer owes: only what they already paid, the full price, or a fixed fee. */
    charge: 'ADVANCE_ONLY' | 'FULL_AMOUNT' | 'FIXED_FEE';
    fixedFee: number;
  };
  tax: {
    /** Agreed prices are treated as GST-inclusive; the breakdown is printed on PDFs. */
    enabled: boolean;
    venueRatePct: number;
    homestayRatePct: number;
  };
  bookingPrefixes: {
    venue: string;
    homestay: string;
    receipt: string;
    expense: string;
  };
  rolePermissions: RolePermissionsMatrix;
}

export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = {
  business: {
    businessName: 'AVYAHA VENTURES',
    tagline: 'Hospitality | Builders & Developers',
    address: 'Bengaluru, Karnataka, India',
    phone: '+91 80 4123 9000',
    email: 'hospitality@avyahaventures.in',
    gstNumber: '',
    currencySymbol: '₹',
    currencyCode: 'INR',
    invoiceFooter: 'AVYAHA VENTURES — Hospitality | Builders & Developers. Computer-generated official document.',
  },
  venueSlots: {
    morningStart: '07:00',
    morningEnd: '14:00',
    eveningStart: '16:00',
    eveningEnd: '23:00',
    fullDayStart: '07:00',
    fullDayEnd: '23:00',
    releaseNoShowSlot: true,
  },
  homestayPolicy: {
    defaultCheckInTime: '14:00',
    defaultCheckOutTime: '11:00',
    allowSameDayTurnover: true,
    weekendDays: [5, 6],
  },
  noShowPolicy: {
    charge: 'ADVANCE_ONLY',
    fixedFee: 0,
  },
  tax: {
    enabled: false,
    venueRatePct: 0,
    homestayRatePct: 0,
  },
  bookingPrefixes: {
    venue: 'VEN',
    homestay: 'HMS',
    receipt: 'RCP',
    expense: 'EXP',
  },
  rolePermissions: DEFAULT_ROLE_PERMISSIONS,
};

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  permissions: Record<PermissionKey, boolean>;
  isActive: boolean;
  lastLoginAt: string | null;
  mustChangePassword: boolean;
}

export const EVENT_TYPES = [
  'Wedding',
  'Reception',
  'Engagement',
  'Sangeet / Haldi',
  'Birthday Party',
  'Anniversary',
  'Corporate Event',
  'Conference / Seminar',
  'Cultural Program',
  'Private Gathering',
  'Other',
];

export const COMMON_FACILITIES = [
  'Wi-Fi',
  'Air Conditioning',
  'Parking',
  'Power Backup',
  'Kitchen Access',
  'Private Balcony',
  'Garden / Lawn',
  'Swimming Pool',
  'Bonfire Area',
  'Caretaker on Site',
  'CCTV Security',
  'Hot Water',
  'Smart TV',
  'Breakfast Included',
  'Wheelchair Accessible',
];

export const MIN_PASSWORD_LENGTH = 8;

/** Reports that need more than the general "View Reports" permission. */
export const REPORT_EXTRA_PERMISSION: Partial<Record<ReportType, PermissionKey>> = {
  property_wise_revenue: 'viewProfitability',
  net_profit: 'viewProfitability',
  expenses: 'viewExpenses',
  payment_collection_history: 'viewPayments',
  outstanding_payments: 'viewPayments',
};
