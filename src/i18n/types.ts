import type { CameraProblem } from "@/components/media/camera-capture";
import type { AccessPlatform, DevicePermission } from "@/features/device-access/model";
import type { PhotoProblem } from "@/features/id-scan/quality";
import type { DashboardMetricKey } from "@/data/dashboard-metrics";
import type { ReportedCheck, SystemEventKind, SystemEventLevel } from "@/features/developer/events";
import type { ControlKey } from "@/features/controls/model";
import type { SetupKey } from "@/features/developer/settings";
import type { SettingsError } from "@/features/developer/settings-actions";
import type { WaitingKind } from "@/features/developer/waiting";
import type { HealthCheckKey, PlanName, PlanSource, SystemState } from "@/features/developer/health";
import type { RegistrationReviewError } from "@/features/registration/model";
import type { RecoveryCreateError, RecoveryRefuseResult } from "@/features/auth/recovery";
import type { AuthErrorCode } from "@/features/auth/errors";
import type { ProfileError } from "@/features/auth/profile";
import type { BranchFormError } from "@/features/branches/model";
import type { BranchStatus } from "@/data/branch-directory";
import type { SupportError, SupportStatus, TicketFilter } from "@/features/support/model";
import type { AdminPageKey, ApplicationsPageKey, DeveloperPageKey, FollowupPageKey, SupervisorPageKey } from "@/i18n/config";
import type { FieldPageKey } from "@/features/field/dashboard";
import type { DashboardKey, SystemRoleKey } from "@/lib/roles";
import type { fleet as fleetSource } from "@/i18n/messages/fleet/ar";
import type { monitor as monitorSource } from "@/i18n/messages/monitor/ar";
import type { supervisor as supervisorSource } from "@/i18n/messages/supervisor/ar";
import type { excellence as excellenceSource } from "@/i18n/messages/excellence/ar";
import type { assignments as assignmentsSource } from "@/i18n/messages/assignments/ar";
import type { branchProfiles as branchProfilesSource } from "@/i18n/messages/branch-profiles/ar";
import type { driver as driverSource } from "@/i18n/messages/driver/ar";
import type { applications as applicationsSource } from "@/i18n/messages/applications/ar";
import type { viewAs as viewAsSource } from "@/i18n/messages/view-as/ar";
import type { vault as vaultSource } from "@/i18n/messages/vault/ar";
import type { offline as offlineSource } from "@/i18n/messages/offline/ar";
import type { wallet as walletSource } from "@/i18n/messages/wallet/ar";
import type { delays as delaysSource } from "@/i18n/messages/delays/ar";
import type { operations as operationsSource } from "@/i18n/messages/operations/ar";
import type { appeals as appealsSource } from "@/i18n/messages/appeals/ar";
import type { terms as termsSource } from "@/i18n/messages/terms/ar";
import type { translation as translationSource } from "@/i18n/messages/translation/ar";
import type { vehicleService as vehicleServiceSource } from "@/i18n/messages/vehicle-service/ar";
import type { faults as faultsSource } from "@/i18n/messages/faults/ar";
import type { search as searchSource } from "@/i18n/messages/search/ar";

/** Car Washes (Workers, 2026-12-15); the Arabic dictionary defines the keys. */
/** Maintenance cards, workshops, and My Trips strings; the Arabic dictionary defines the keys. */
export type FleetMessages = typeof fleetSource;
/** Follow-up fleet monitoring, Saved, Worker Evaluation, and Worker work reports; the Arabic dictionary defines the keys. */
export type MonitorMessages = typeof monitorSource;
/** Maintenance Supervisor dashboard, sidebar counters, and notifications; the Arabic dictionary defines the keys. */
export type SupervisorMessages = typeof supervisorSource;
/** Excellence & evaluation dashboard and evaluation cards; the Arabic dictionary defines the keys. */
export type ExcellenceMessages = typeof excellenceSource;
/** Assigned tasks (Admin branch page and assignee dashboards); the Arabic dictionary defines the keys. */
export type AssignmentMessages = typeof assignmentsSource;
/** "View as" (تبديل الحساب) dialog and view-only banner; the Arabic dictionary defines the keys. */
export type ViewAsMessages = typeof viewAsSource;
/** Vault (الخزنة, Admin money ledger); the Arabic dictionary defines the keys. */
export type VaultMessages = typeof vaultSource;
/** Supervisor bank account and branch inventory (2026-12-22); the Arabic dictionary defines the keys. */
export type WalletMessages = typeof walletSource;
/** Working without a connection (2026-12-27); the Arabic dictionary defines the keys. */
export type OfflineMessages = typeof offlineSource;

/** Delay monitoring: types come from the Arabic source dictionary. */
export type DelayMessages = typeof delaysSource;
/** Task holds, availability, task acceptance, trip closing, notes; the Arabic dictionary defines the keys. */
export type OperationsMessages = typeof operationsSource;
/** Appeals against a poor evaluation (2026-12-22); the Arabic dictionary defines the keys. */
export type AppealMessages = typeof appealsSource;
export type TermsMessages = typeof termsSource;
/** Automatic translation of what people type (2026-12-27); the Arabic dictionary defines the keys. */
export type TranslationMessages = typeof translationSource;
/** Fault reports «اكتشاف عطل» (2026-12-22); the Arabic dictionary defines the keys. */
export type VehicleServiceMessages = typeof vehicleServiceSource;
export type FaultMessages = typeof faultsSource;
/** Global search (2026-12-23); the Arabic dictionary defines the keys. */
export type SearchMessages = typeof searchSource;
/** Driver dashboard, trips, and vehicle pages; the Arabic dictionary defines the keys. */
export type DriverMessages = typeof driverSource;
/** Applications Department dashboard, Drivers directory and profile (2026-12-22); the Arabic dictionary defines the keys. */
export type ApplicationsMessages = typeof applicationsSource;
/** Admin branch page cards and team member / vehicle profiles; the Arabic dictionary defines the keys. */
export type BranchProfileMessages = typeof branchProfilesSource;

export type AuthFieldKey = "email" | "password";
export type NotificationCategory = "maintenance" | "workshop" | "parts" | "trips" | "approvals" | "messages" | "support" | "tasks" | "finance" | "announcement";
export type NotificationPeriod = "today" | "yesterday" | "earlier";
export type AdminDashboardMetricId =
  | "vehicles" | "openCards" | "alerts" | "waitingWorkshop" | "needsAction"
  | "branches" | "atWorkshop" | "lateVehicles" | "totalCost" | "paid" | "vaultBalance" | "fundingGap";

export type NotificationPriority = "normal" | "urgent";

export type Messages = {
  appName: string;
  fleet: FleetMessages;
  monitor: MonitorMessages;
  supervisor: SupervisorMessages;
  excellence: ExcellenceMessages;
  assignments: AssignmentMessages;
  driver: DriverMessages;
  applications: ApplicationsMessages;
  branchProfiles: BranchProfileMessages;
  viewAs: ViewAsMessages;
  vault: VaultMessages;
  wallet: WalletMessages;
  offline: OfflineMessages;
  delays: DelayMessages;
  operations: OperationsMessages;
  appeals: AppealMessages;
  terms: TermsMessages;
  translation: TranslationMessages;
  faults: FaultMessages;
  vehicleService: VehicleServiceMessages;
  search: SearchMessages;
  adminDashboardMetrics: readonly {
    /** Which live figure the card shows (see `components/dashboard/admin-dashboard.tsx`). */
    id: AdminDashboardMetricId;
    label: string;
    unit?: string;
    details: readonly [string, string];
  }[];
  adminDashboardReports: {
    fleetStatusTitle: string;
    fleetStatusDescription: string;
    branchCompletionTitle: string;
    branchCompletionDescription: string;
    /** Single-branch view: "Completion trend · {branch}". */
    trendTitle: string;
    trendDescription: string;
    /** Change from the first to the last slot with cards: "{change}" is signed percentage points. */
    trendUp: string;
    trendDown: string;
    trendFlat: string;
    /** Dashboard card change arrows: "{change}" is the unsigned difference. */
    metricChangeUp: string;
    metricChangeDown: string;
    metricChangeFlat: string;
    /** Window of the change arrows: "{days}" is the selected period. */
    metricChangeSince: string;
    periodsLabel: string;
    periods: readonly [string, string, string];
    fleetStatuses: readonly [string, string, string];
    noDataTitle: string;
    noDataDescription: string;
    /** "{completed} of {handled} done with no delay or problem", and the same as a bare share. */
    completionDetail: string;
    completionShare: string;
    completionNoWork: string;
    /** "Day {day} of {days}" of the chosen period. */
    completionProgress: string;
    /** "Period before: {rate}". */
    completionBefore: string;
    completionEmpty: string;
    completionFailed: string;
    /** "{count} vehicles". */
    fleetTotal: string;
  };
  adminDashboardActivity: {
    activitiesTitle: string;
    activitiesDescription: string;
    activitiesEmpty: string;
    supportTitle: string;
    supportDescription: string;
    supportEmpty: string;
    activitiesTab: string;
    extensionsTab: string;
    tabsLabel: string;
    extensionsEmpty: string;
  };
  /** Progressive loading on dashboard cards (2026-12-16). */
  loadMore: { label: string; loading: string; showing: string; failed: string };
  common: {
    demoLabel: string;
    demoNotice: string;
    demoAccount: string;
    languageLabel: string;
    unavailable: string;
    /** A back link that returns to the previous page. */
    back: string;
  };
  navigation: {
    label: string;
    dashboard: string;
    adminPages: Record<AdminPageKey, string>;
    followupPages: Record<FollowupPageKey, string>;
    applicationsPages: Record<ApplicationsPageKey, string>;
    supervisorPages: Record<SupervisorPageKey | "dashboard", string>;
    developerPages: Record<DeveloperPageKey, string>;
    fieldPages: Record<FieldPageKey, string>;
    roles: Record<SystemRoleKey, string>;
    /** Screen-reader text of the sidebar badges; "{count}" is the number. */
    badges: {
      accountRequests: string;
      delayedVehicles: string;
      onTheRoad: string;
      vehiclesNeedingAction: string;
      lateWorkshops: string;
      pendingReviews: string;
      evaluationRequests: string;
      newTasks: string;
      systemEvents: string;
    };
    /** Above every page of the Admin and the Developer while the system is closed. */
    maintenance: { title: string; note: string; open: string };
    hideSidebar: string;
    showSidebar: string;
    openMenu: string;
    closeMenu: string;
    /** Sidebar profile menu button (search, notifications, language, switch account, profile, sign out). */
    accountMenu: string;
    /** Account menu: opens the first-use tour again. */
    tourReplay: string;
  };
  developerPage: {
    health: {
      title: string;
      checkedAt: string;
      plan: string;
      refresh: string;
      refreshing: string;
      offline: string;
      offlineNone: string;
      checkDisconnected: string;
      latency: string;
      usedOf: string;
      connectionsValue: string;
      monitorValue: string;
      /** The app's daily jobs. filesValue: {photos} and {voice} hold jobPreview or jobDeleted ({count}); erasureValue: {accounts} the same. */
      filesValue: string;
      erasureValue: string;
      jobNever: string;
      jobPreview: string;
      jobDeleted: string;
      backupValue: string;
      backupNone: string;
      /** Google Translation: these two replace the status word; nothing more is shown (2026-12-27). */
      connected: string;
      notConnected: string;
      translationOn: string;
      translationOff: string;
      statuses: Record<"healthy" | "warning" | "critical" | "disconnected" | "unknown", string>;
      /** The system in one word, and what makes it at risk or collapsed. */
      states: Record<SystemState, string>;
      stateCause: string;
      hostUnreadable: string;
      checks: Record<HealthCheckKey, string>;
      plans: Record<PlanName, string>;
      /** Beside the plan when Supabase did not name it, so the setting is never taken for a fact. */
      planNotes: Record<Exclude<PlanSource, "supabase">, string>;
      connectionsIdle: string;
      monitorNever: string;
      monitorOk: string;
      monitorFailures: string;
      jobFailed: string;
      notStarted: string;
      nextStep: string;
      /** Health charts: the line under each meter ({placeholders} as in the check's values); a check missing here uses its sentence. */
      tile: Partial<Record<HealthCheckKey, string>>;
      limitAt: string;
      /** What to do about a check: `start` when its job has never run, `fix` when it has a problem. */
      start: Partial<Record<HealthCheckKey, string>>;
      fix: Partial<Record<HealthCheckKey, string>>;
    };
    /** The Developer's notifications: the system itself, never the daily work (2026-12-28). */
    events: {
      title: string;
      description: string;
      openTitle: string;
      openDescription: string;
      openEmpty: string;
      openEmptyNote: string;
      pastTitle: string;
      pastDescription: string;
      pastEmpty: string;
      lastCheck: string;
      neverChecked: string;
      unavailable: string;
      isNew: string;
      solved: string;
      levels: Record<SystemEventLevel, string>;
      /** {time}: a date; {duration}: how long ("3 hours"); {count}: a number. */
      since: string;
      at: string;
      lasted: string;
      repeated: string;
      show: string;
      /** The title of each check's problem, and the line with its figures. */
      checks: Record<ReportedCheck, string>;
      used: string;
      reached: string;
      response: string;
      lastBackup: string;
      jobs: string;
      route: string;
      /** What to do where the health check has no words of its own. */
      fix: Record<"cronJobs" | "gpsRetention" | "page_error" | "sign_in_blocked" | "stopped" | "jobs_paused", string>;
      kinds: Record<Exclude<SystemEventKind, "check">, { title: string; body: string }>;
    };
    /** What waits for the Developer's answer, on the overview. kinds: what each one is; {number}: the ticket's. */
    waiting: { title: string; description: string; empty: string; emptyNote: string; incomplete: string; kinds: Record<WaitingKind, string> };
    /** The Developer's Settings: the switches of the system, the jobs that can be run at once, and the keys still missing (2026-12-28). */
    settings: {
      openVercel: string;
      openSupabase: string;
      saving: string;
      saved: string;
      cancel: string;
      /** The switches could not be read. */
      unusable: string;
      needsKey: string;
      needsTable: string;
      /** {count} */
      dueNow: string;
      offlineRoles: string;
      /** The word beside a switch: for what people come through, and for what runs. */
      door: Record<"on" | "off", string>;
      service: Record<"on" | "off", string>;
      errors: Record<SettingsError, string>;
      groups: Record<"access" | "services" | "deletion" | "jobs", { title: string; description: string }>;
      /** on, off: what holds while the switch is so. `maintenance` is worded as staff access, so on is open. */
      controls: Record<ControlKey, { title: string; on: string; off: string }>;
      /** openTrips, due: {count} */
      confirms: { maintenance: { title: string; body: string; confirm: string }; deletion: { body: string; confirm: string }; run: { body: string; confirm: string }; openTrips: string; due: string; dueUnknown: string };
      /** last, lastFailed: {time}; counted, deleted, translated: {count} */
      jobs: Record<"run" | "running" | "last" | "lastFailed" | "never" | "counted" | "deleted" | "translated", string> & { items: Record<"translations" | "file_retention" | "account_erasure", { title: string; does: string }> };
      missing: { title: string; description: string; items: Record<SetupKey, { title: string; next: string }> };
    };
    settingsDescription: string;
    overviewTitle: string;
    overviewDescription: string;
    usersTitle: string;
    usersDescription: string;
    userCount: string;
    userName: string;
    userIdentifier: string;
    userRole: string;
    userStatus: string;
    joinedAt: string;
    lastSignIn: string;
    accountStatuses: { active: string; invited: string; pending: string; none: string; banned: string };
    unknownUser: string;
    previous: string;
    next: string;
    pageNumber: string;
    usersEmpty: string;
    usersError: string;
    activityTitle: string;
    activityDescription: string;
    activityFilters: { all: string; logins: string; failures: string; security: string };
    actorColumn: string;
    actionColumn: string;
    timeColumn: string;
    ipColumn: string;
    deviceColumn: string;
    outcomeColumn: string;
    success: string;
    failure: string;
    anonymous: string;
    activityEmpty: string;
    activityError: string;
    activityNotConfigured: string;
    activityCount: string;
    actionLabels: {
      loginSucceeded: string;
      loginFailed: string;
      logout: string;
      accountActivated: string;
      approvalApproved: string;
      approvalRejected: string;
      privilegedAccess: string;
      accessDenied: string;
      auditViewed: string;
      passwordRecoveryCode: string;
      passwordRecoveryFailed: string;
      passwordRecoveryAccepted: string;
      passwordRecoveryConfirmed: string;
      passwordRecoveryRefused: string;
      announcementSent: string;
      settingsChanged: string;
      jobStarted: string;
      passwordResetRequested: string;
      passwordReset: string;
    };
    /** One-time password recovery code (2026-12-24). description: {name}, {identifier}; expiresIn: {time} left. */
    recovery: Readonly<Record<"column" | "button" | "title" | "description" | "sendTo" | "create" | "creating" | "code" | "copy" | "copied" | "expiresIn" | "expired" | "warning" | "close" | "cancel", string>
      & { steps: readonly string[]; errors: Record<RecoveryCreateError, string> }>;
    /** Developer console layout (2026-12-16). */
    console: Record<"glanceLabel" | "glanceStatus" | "glanceStatusNote" | "glanceAttention" | "glanceAttentionNote" | "glanceAttentionIncluding" | "glanceAllClear" | "glanceAudit" | "glanceAuditNote" | "checksTitle" | "checksDescription" | "activityRecentTitle" | "viewAll" | "searchLabel" | "searchPlaceholder" | "roleFilter" | "allRoles" | "noRole" | "apply" | "clear" | "totalAccounts" | "matchingAccounts" | "byRole" | "pageOf" | "filtersLabel" | "sourceColumn" | "filteredHint", string>;
  };
  headerControls: {
    searchButton: string;
    messages: string;
    unreadCount: string;
    recentNotifications: string;
    recentMessages: string;
    viewAllNotifications: string;
    openCommunications: string;
    inboxLoading: string;
    inboxError: string;
    noMessages: string;
    accountRequests: string;
    popupOpen: string;
    popupDismiss: string;
    popupNew: string;
    popupMore: string;
    notifications: string;
    calendar: string;
    branch: string;
    allBranches: string;
    riyadh: string;
    jeddah: string;
    dammam: string;
    makkah: string;
    timeRange: string;
    last30Days: string;
    last7Days: string;
    last90Days: string;
    updatedRecently: string;
  };
  roleDashboards: Record<DashboardKey, {
    description: string;
    summaryLabel: string;
    /** Admin only: the money cards' row (card estimates and the Vault). */
    moneyLabel?: string;
    metrics: readonly [string, string, string];
    panels: readonly [
      { title: string; description: string },
      { title: string; description: string },
      { title: string; description: string },
    ];
    responsibility: string;
  }>;
  onboarding: {
    requestedRole: string;
    chooseRole: string;
    pendingTitle: string;
    pendingDescription: string;
    pendingWaiting: string;
    pendingApprovedTitle: string;
    pendingSigningIn: string;
    pendingRejectedTitle: string;
    pendingRejectedDescription: string;
    pendingAutoSignInFailed: string;
    pendingCheckFailed: string;
    pendingContinueToLogin: string;
    approvedTitle: string;
    profileTitle: string;
    profileDescription: string;
    profileViewTitle: string;
    profileViewDescription: string;
    settingsTitle: string;
    settingsDescription: string;
    profileEdit: string;
    profileEditTitle: string;
    profileEditDescription: string;
    profileBranchLocked: string;
    profileBranchAllSakaka: string;
    profileName: string;
    profileEmail: string;
    profileRole: string;
    profileNotAdded: string;
    /** First-time form, for people who hardly read (user, 2026-12-27): short everyday words. `missing`: what to do in a detail left empty. */
    firstTime: Readonly<{
      finish: string;
      labels: Readonly<Record<"birthDate" | "phone" | "nationality" | "idNumber" | "branch" | "shift", string>>;
      missing: Readonly<Record<"birthDate" | "phone" | "nationality" | "idNumber" | "branch" | "shift", string>>;
    }>;
    allSakakaBranches: string;
    profileBranchReselect: string;
    profileDone: string;
    /** Beside a detail just saved. */
    profileFieldSaved: string;
    profileFieldRequired: string;
    profileSaved: string;
    picture: Readonly<{ label: string; upload: string; /** Under "upload", in the large box. */ hint: string; change: string; remove: string; saving: string; errors: Readonly<Record<"invalidImage" | "imageTooLarge" | "forbidden" | "failed", string>> }>;
    personalInformation: string;
    age: string;
    birthDate: string;
    /** The three lists of the date of birth. */
    birthDateParts: { day: string; month: string; year: string };
    phone: string;
    phonePlaceholder: string;
    nationality: string;
    nationalityPlaceholder: string;
    nationalitySearch: string;
    nationalityNoMatches: string;
    address: string;
    addressPlaceholder: string;
    city: string;
    cityPlaceholder: string;
    branch: string;
    branchPlaceholder: string;
    /** Iqama or Saudi national ID (user decision 2026-12-22). */
    idNumber: string;
    idNumberPlaceholder: string;
    idNumberHint: string;
    /** Filling the ID number from a photo of the card, on the device only. */
    idScan: {
      /** The button beside the field. */
      short: string;
      scan: string; privacy: string; title: string; capture: string; cancel: string; starting: string; holdStill: string; ready: string;
      reviewTitle: string; photoAlt: string; rejected: string; reading: string; found: string; notRead: string; use: string; retake: string;
      add: string; chooseFile: string; chooseAnother: string; fileFailed: string;
      problems: Record<PhotoProblem, string>;
      camera: Record<CameraProblem, string>;
    };
    /** Appended to the label of a field that may be left empty. */
    optional: string;
    shift: string;
    shiftPlaceholder: string;
    shiftOptions: { morning: string; evening: string; both: string };
    saveProfile: string;
    profileErrors: Record<ProfileError, string>;
    branchesUnavailable: string;
    shiftsUnavailable: string;
    noShifts: string;
    shiftPeriodMissing: string;
    noBranches: string;
    backToRegister: string;
  };
  dashboard: {
    eyebrow: string;
    title: string;
    description: string;
    summaryLabel: string;
    metrics: Record<DashboardMetricKey, string>;
    noDataTitle: string;
    noDataDescription: string;
    vehiclesTitle: string;
    vehiclesDescription: string;
    updatesTitle: string;
    updatesDescription: string;
    responsibility: string;
    backToDashboard: string;
  };
  branchDirectory: {
    description: string;
    addBranch: string;
    addBranchTitle: string;
    addBranchDescription: string;
    branchName: string;
    branchNamePlaceholder: string;
    supervisorLabel: string;
    supervisorPlaceholder: string;
    workshopLabel: string;
    workshopPlaceholder: string;
    statusLabel: string;
    chooseStatus: string;
    cancel: string;
    saveBranch: string;
    editBranch: string;
    editAction: string;
    updateBranch: string;
    noSupervisor: string;
    activateBranch: string;
    activateAction: string;
    activateConfirm: string;
    deactivateBranch: string;
    deactivateAction: string;
    deactivateConfirm: string;
    deleteBranch: string;
    deleteAction: string;
    deleteConfirm: string;
    /** Beside a supervisor who already leads another branch: "{branch}" is its name. */
    supervisorTakenOption: string;
    saving: string;
    duplicateBranch: string;
    formErrors: Record<BranchFormError, string>;
    loadingTitle: string;
    loadErrorTitle: string;
    loadErrorDescription: string;
    notConfiguredDescription: string;
    retry: string;
    detailTitle: string;
    detailDescription: string;
    back: string;
    teamTitle: string;
    teamDescription: string;
    teamEmpty: string;
    vehiclesTitle: string;
    vehiclesDescription: string;
    vehiclesEmpty: string;
    detailFilters: { role: string; allRoles: string; status: string; allStatuses: string; noMembers: string; noVehicles: string; };
    detailLoading: string;
    detailLoadError: string;
    teamBranchSupervisor: string;
    teamVehicleSupervisor: string;
    teamVehicles: string;
    vehicleSupervisor: string;
    vehicleNoCard: string;
    vehicleCardDue: string;
    vehicleStatus: string;
    vehicleStatusNote: string;
    workersNote: string;
    vehiclesNote: string;
    openCardsNote: string;
    completionNote: string;
    completionChangeNote: string;
    completionSame: string;
    completionPrevious: string;
    completionTrendTitle: string;
    completionTrendDescription: string;
    reportsTitle: string;
    vehicleStatusTitle: string;
    vehicleStatusDescription: string;
    completionTrendEmpty: string;
    completionTrendError: string;
    totalCostNote: string;
    paidNote: string;
    remainingNote: string;
    summaryLabel: string;
    cards: {
      branches: string;
      branchesNote: string;
      vehicles: string;
      vehiclesNote: string;
      openCards: string;
      openCardsNote: string;
      attentionBranches: string;
      attentionBranchesNote: string;
    };
    listTitle: string;
    listDescription: string;
    searchLabel: string;
    searchPlaceholder: string;
    resultCount: string;
    emptyTitle: string;
    emptyDescription: string;
    /** Tabs of a branch card on phones and tablets (the desktop table shows every column). */
    cardTabs: { label: string; overview: string; fleet: string; finance: string };
    columns: { name: string; region: string; supervisor: string; workers: string; vehicles: string; operationalVehicles: string; inMaintenanceVehicles: string; delayedVehicles: string; openCards: string; workshop: string; completion: string; totalCost: string; paid: string; remaining: string; status: string; actions: string };
    /** What every branch shows as its region (user decision 2026-12-26). */
    allRegions: string;
    states: Record<BranchStatus, string>;
  };
  gpsTracking: {
    staleTrips: { title: string; description: string; started: string; lastSeen: string; neverSeen: string; openHistory: string; more: string; tripNumber: string; trip: string };
    mapTitle: string;
    regionLabel: string;
    peopleTitle: string;
    sourcePendingTitle: string;
    sourcePendingDescription: string;
    noLocationsTitle: string;
    noLocationsDescription: string;
    mapAttribution: string;
    /** A place written by hand above a map (2026-12-30). */
    placeSearch: Record<"label" | "placeholder" | "finding" | "found" | "notFound" | "outside" | "failed" | "results", string>;
  };
  reportsPage: {
    description: string;
    monthly: {
      monthLabel: string;
      previousMonth: string;
      nextMonth: string;
      tabsLabel: string;
      tabs: Record<"overview" | "employees" | "accounts", string>;
      groups: Record<"fleet" | "maintenance" | "trips" | "staff" | "work" | "assigned" | "financial", string>;
      branchesTitle: string;
      branchesDescription: string;
      branchColumns: Record<"index" | "branch" | "totalVehicles" | "operationalVehicles" | "vehiclesInMaintenance" | "vehiclesWithOverdueCards" | "openCards" | "cardsOpened" | "cardsClosed" | "tasksCompleted" | "tripsStarted" | "completedTrips" | "peopleWithTrips" | "employees" | "workFinished" | "workApproved" | "assignedCompleted" | "estimatedCostSar" | "paidSar" | "outstandingSar", string>;
      total: string;
      employeesTitle: string;
      employeesDescription: string;
      roleLabel: string;
      allRoles: string;
      employeeColumns: Record<"index" | "employee" | "role" | "branch" | "tripsStarted" | "tripsCompleted" | "tripHours" | "cardsOpened" | "cardsClosed" | "maintenanceTasks" | "workFinished" | "workApproved" | "workPending" | "workRejected" | "rating" | "assignedCompleted", string>;
      notRated: string;
      noBranch: string;
      employeesEmptyTitle: string;
      employeesEmptyDescription: string;
      downloadEmployees: string;
      overviewTitle: string;
      overviewDescription: string;
      kpis: Record<"vehicles" | "inMaintenance" | "pastDue" | "openCards" | "cardsOpened" | "cardsClosed" | "tasksCompleted" | "tripsCompleted" | "tripHours" | "peopleWithTrips" | "employees" | "activeEmployees" | "workApproved" | "assignedCompleted" | "estimatedCost" | "paid" | "outstanding", string>;
      topWorkersTitle: string;
      topWorkersEmpty: string;
      /** {count}, {rating} */
      topWorkerDetail: string;
      pastDueTitle: string;
      pastDueEmpty: string;
      /** {count} */
      pastDueDetail: string;
      dailyTitle: string;
      dailyDescription: string;
      dayColumns: Record<"date" | "totalVehicles" | "operationalVehicles" | "vehiclesInMaintenance" | "vehiclesWithOverdueCards" | "openCards" | "cardsOpened" | "cardsClosed" | "tasksCompleted" | "startedTrips" | "completedTrips" | "driversWithTrips" | "estimatedCostSar" | "paidSar" | "outstandingSar" | "runningOutstandingSar", string>;
      /** Shown for days of the current month after today. */
      upcomingDay: string;
      /** Shown in a cell with no value. */
      notAvailable: string;
      exportButton: string;
      exportPdf: string;
      exportPdfHint: string;
      exportExcel: string;
      exportExcelHint: string;
      exportPreparing: string;
      exportFailed: string;
      exportNotSaved: string;
      /** {time} */
      exportGenerated: string;
      exportWeekday: string;
      exportBranch: string;
      exportSupervisor: string;
      exportNoSupervisor: string;
      exportMonth: string;
      today: string;
    };
    filtersLabel: string;
    fromLabel: string;
    toLabel: string;
    branchLabel: string;
    allBranches: string;
    focusLabel: string;
    focuses: Record<"general" | "drivers" | "workers", string>;
    apply: string;
    /** {days} */
    rangeHint: string;
    rangeAdjusted: string;
    summaryLabel: string;
    /** {from}, {to} */
    periodTotals: string;
    /** {date} */
    asOf: string;
    summary: {
      completedTrips: string;
      cardsOpened: string;
      cardsClosed: string;
      tasksCompleted: string;
      totalVehicles: string;
      vehiclesInMaintenance: string;
      vehiclesWithOverdueCards: string;
      openCards: string;
      estimatedCost: string;
      paidToDate: string;
      outstanding: string;
    };
    tableTitle: string;
    tableDescription: string;
    columns: Record<"date" | "branch" | "totalVehicles" | "operationalVehicles" | "vehiclesInMaintenance" | "vehiclesWithOverdueCards" | "completedTrips" | "driversWithTrips" | "startedTrips" | "tasksCompleted" | "cardsOpened" | "cardsClosed" | "estimatedCostSar" | "paidToDateSar" | "outstandingSar" | "openCards", string>;
    definitions: Record<"date" | "branch" | "totalVehicles" | "operationalVehicles" | "vehiclesInMaintenance" | "vehiclesWithOverdueCards" | "completedTrips" | "driversWithTrips" | "startedTrips" | "tasksCompleted" | "cardsOpened" | "cardsClosed" | "estimatedCostSar" | "paidToDateSar" | "outstandingSar" | "openCards", string>;
    groups: Record<"primary" | "drivers" | "workers" | "financial", string>;
    columnsButton: string;
    columnsMenuTitle: string;
    resetColumns: string;
    lockedColumn: string;
    /** {column} */
    sortBy: string;
    expandRow: string;
    collapseRow: string;
    details: {
      fleet: string;
      maintenance: string;
      trips: string;
      financial: string;
      cardsWithoutEstimate: string;
    };
    /** {page}, {pages} */
    pageStatus: string;
    /** {count} */
    rowCount: string;
    previousPage: string;
    nextPage: string;
    definitionsTitle: string;
    previousReportsTitle: string;
    previousReportsDescription: string;
    downloadReport: string;
    historyEmpty: string;
    historyUnavailable: string;
    historyNotConfigured: string;
    /** {time} */
    historyDownloadedAt: string;
    historyFinancial: string;
    historyAllBranches: string;
    historyFailed: string;
    historyDelete: string;
    historyDeleteTitle: string;
    /** {title}, {scope} */
    historyDeleteMessage: string;
    historyDeleting: string;
    historyDeleted: string;
    historyDeleteFailed: string;
    notReported: string;
    /** {count} */
    unattributedTrips: string;
    emptyTitle: string;
    emptyDescription: string;
    loading: string;
    errors: {
      forbidden: string;
      notConfigured: string;
      tooLarge: string;
      unavailable: string;
      retry: string;
    };
  };
  /** GPS diagnostic mode on the supervisor's device (`?gps-diagnostics=1`), for real-world testing. */
  gpsDiagnostics: {
    title: string;
    privacyNote: string;
    thresholdsTitle: string;
    thresholds: { pathAccuracy: string; maxSpeed: string; signalAccuracy: string; sendEvery: string };
    summaryTitle: string;
    metrics: {
      fixes: string; signalFixes: string; signalButInaccurate: string; accepted: string; sent: string;
      rejectedAccuracy: string; rejectedJump: string; rejectedOrder: string; confirmedJumps: string; maxJumpSpeed: string;
      timeouts: string; unavailable: string;
      accuracyBest: string; accuracyMedian: string; accuracyP90: string; accuracyWorst: string;
      gapMedian: string; gapMax: string; gapsOver60: string;
    };
    bucketsTitle: string;
    bucketUnknown: string;
    recentTitle: string;
    columns: { time: string; source: string; outcome: string; accuracy: string; distance: string; speed: string; gap: string };
    sources: { watch: string; initial: string; probe_high: string; probe_low: string; resume: string };
    outcomes: { sent: string; not_due: string; outside_region: string; low_accuracy: string; jump: string; out_of_order: string; timeout: string; unavailable: string };
    confirmed: string;
    exportCsv: string;
    clear: string;
    empty: string;
    units: { m: string; kmh: string; s: string };
    /** Duration parts; `{n}` is the number. */
    duration: { h: string; m: string; s: string };
    /** Admin trip detail: stored points of this path and how many the filter hid. */
    stored: { title: string; note: string; stored: string; drawn: string; lowAccuracy: string; jumps: string; outOfOrder: string; confirmed: string; maxGap: string };
  };
  /** After the browser refused Location, the Camera or the Microphone (components/media/permission-help.tsx). */
  permissionHelp: {
    names: Record<DevicePermission, string>;
    /** Its question was closed: it can be asked again. */
    ask: string;
    /** It will not ask again: the steps for each kind of device follow. */
    blocked: string;
    steps: Record<AccessPlatform, string[]>;
    stillBlocked: string;
    /** The site is allowed, but the device refuses the browser. */
    device: string;
    noMicrophone: string;
    how: string;
  };
  /** Asking for the camera again after it was refused (shared by every photo camera). */
  cameraAccess: {
    title: string;
    description: string;
    stillBlocked: string;
    allow: string;
    retry: string;
    chooseFile: string;
  };
  fieldAccess: {
    dialogTitle: string;
    dialogDescription: string;
    locationTitle: string;
    locationDescription: string;
    locationFeatures: string[];
    cameraTitle: string;
    cameraDescription: string;
    backgroundNote: string;
    allow: string;
    notNow: string;
    requesting: string;
    enable: string;
    statusLabel: string;
    status: {
      active: string;
      paused: string;
      denied: string;
      gps_off: string;
      signal_lost: string;
      unsupported: string;
      ended: string;
      prompt: string;
      starting: string;
      stationary: string;
      connection_lost: string;
    };
    deniedHelp: string;
    gpsOffHelp: string;
    signalLostHelp: string;
    connectionLostHelp: string;
    unsupportedHelp: string;
    /** A trip was refused: no Location (user decision 2026-12-22: no trip without Location and Camera). */
    tripNeedsLocation: string;
    /** A trip was refused: no Camera. */
    tripNeedsCamera: string;
    /** An open trip lacks Location or Camera: shown in the access dialog. */
    tripNeedsAccess: string;
    cameraStatus: { unknown: string; prompt: string; granted: string; denied: string; unavailable: string; in_use: string; unsupported: string };
    cameraHelp: { denied: string; unavailable: string; in_use: string; unsupported: string };
    enableCamera: string;
    showDetails: string;
    hideDetails: string;
    retry: string;
    cameraWorks: string;
    cameraPreviewLabel: string;
    done: string;
  };
  fieldPanel: {
    title: string;
    description: string;
    trackingTitle: string;
    lastFix: string;
    noFix: string;
    tripTitle: string;
    tripDescription: string;
    destinationLabel: string;
    chooseDestination: string;
    noDestinations: string;
    startTrip: string;
    endTrip: string;
    tripActive: string;
    tripStartedAt: string;
    needLocation: string;
    tripErrors: {
      invalid: string;
      noGeofence: string;
      alreadyActive: string;
      outsideRegion: string;
      activeTask: string;
      failed: string;
      forbidden: string;
    };
    photosTitle: string;
    photosDescription: string;
    cardLabel: string;
    chooseCard: string;
    noCards: string;
    takePhoto: string;
    chooseFile: string;
    capture: string;
    cancel: string;
    cameraPreview: string;
    cameraUnavailable: string;
    uploading: string;
    uploaded: string;
    photoErrors: {
      invalidCard: string;
      invalidFile: string;
      tooLarge: string;
      forbidden: string;
      failed: string;
    };
    recentPhotos: string;
    noPhotos: string;
    loadError: string;
  };
  tripDetail: {
    back: string;
    heading: string;
    history: string;
    person: string;
    phone: string;
    notRegistered: string;
    vehicle: string;
    noVehicle: string;
    route: string;
    noTrip: string;
    progress: string;
    eta: string;
    etaHint: string;
    speed: string;
    speedHint: string;
    remaining: string;
    remainingHint: string;
    kmValue: string;
    mapTitle: string;
    mapDescription: string;
    mapDescriptionNoTrip: string;
    live: string;
    photosTitle: string;
    photosDescription: string;
    photosCount: string;
    noPhotos: string;
    noPhotosDescription: string;
    notesTitle: string;
    notesDescription: string;
    noteLabel: string;
    notePlaceholder: string;
    addNote: string;
    noteSaved: string;
    noNotes: string;
    noteInvalid: string;
    noteFailed: string;
    notFoundTitle: string;
    notFoundDescription: string;
    loadError: string;
    photoAlt: string;
    destination: string;
  };
  movementHistory: {
    title: string;
    heading: string;
    description: string;
    back: string;
    monthLabel: string;
    previousMonth: string;
    nextMonth: string;
    tripsCount: string;
    sidebarTitle: string;
    tripNumber: string;
    inProgress: string;
    duration: string;
    distance: string;
    noDistance: string;
    from: string;
    to: string;
    unknownPlace: string;
    emptyTitle: string;
    emptyDescription: string;
    limited: string;
    retentionNote: string;
    routeExpired: string;
    routeExpiredShort: string;
    routePartial: string;
    mapLabel: string;
    mapEmpty: string;
    mapNoPoints: string;
    mapLoading: string;
    mapError: string;
    retry: string;
    truncated: string;
    startMarker: string;
    endMarker: string;
    currentMarker: string;
    points: string;
    notFoundTitle: string;
    notFoundDescription: string;
    loadError: string;
    loading: string;
  };
  liveCamera: {
    title: string;
    description: string;
    statuses: { connecting: string; live: string; stale: string; waiting: string; offline: string; error: string };
    offlineDescription: string;
    waitingDescription: string;
    staleDescription: string;
    errorDescription: string;
    frameAlt: string;
    lastFrame: string;
    recentPhotos: string;
    sharingTitle: string;
    sharingDescription: string;
    watching: string;
    notWatching: string;
    previewLabel: string;
    cameraUnavailable: string;
    cameraDenied: string;
    switchCamera: string;
    cameraInUse: string;
    cameraUnsupported: string;
    connectionError: string;
  };
  gpsTrackingLive: {
    liveTab: string;
    zonesTab: string;
    liveDescription: string;
    lastSeen: string;
    stopFor: string;
    deviated: string;
    inZone: string;
    /** {coords}: latitude, longitude. */
    position: string;
    openOnMap: string;
    sidebarTitle: string;
    shownCount: string;
    searchLabel: string;
    searchPlaceholder: string;
    allStatuses: string;
    allBranches: string;
    statusFilter: string;
    branchFilter: string;
    activeNow: string;
    onTrip: string;
    noTrip: string;
    contact: string;
    remaining: string;
    lastSpeed: string;
    speedValue: string;
    /** Actual speed against the road limit, when a limit is known. */
    speedWithLimit: string;
    eta: string;
    tripStart: string;
    noResults: string;
    fitAll: string;
    mapLabel: string;
    trip: string;
    statuses: {
      active: string;
      paused: string;
      denied: string;
      gps_off: string;
      signal_lost: string;
      unsupported: string;
      ended: string;
      stationary: string;
      connection_lost: string;
    };
    eventsTitle: string;
    noEvents: string;
    events: {
      stop_started: string;
      stop_ended: string;
      long_stop: string;
      geofence_enter: string;
      geofence_exit: string;
      route_deviation: string;
      route_resumed: string;
      signal_lost: string;
      signal_restored: string;
      permission_denied: string;
      gps_off: string;
      tracking_paused: string;
      tracking_resumed: string;
      tracking_ended: string;
    };
    zonesDescription: string;
    latitude: string;
    longitude: string;
    radius: string;
    save: string;
    saved: string;
    branch: string;
    center: string;
    noZones: string;
    zoneErrors: {
      invalid: string;
      notFound: string;
      forbidden: string;
      failed: string;
    };
    noPeopleTitle: string;
    noPeopleDescription: string;
    refreshError: string;
    loadErrorTitle: string;
    liveStatus: string;
    durationMinutes: string;
    durationHours: string;
    accuracy: string;
  };
  communicationsPage: {
    description: string;
    sourcePending: string;
    title: string;
    listDescription: string;
    conversationCount: string;
    searchLabel: string;
    searchPlaceholder: string;
    roleFilter: string;
    allRoles: string;
    branchFilter: string;
    allBranches: string;
    noBranch: string;
    noConversationsTitle: string;
    noConversationsDescription: string;
    threadTitle: string;
    threadDescription: string;
    noThreadTitle: string;
    noThreadDescription: string;
    composerLabel: string;
    composerPlaceholder: string;
    sendMessage: string;
    loading: string;
    loadErrorTitle: string;
    loadErrorDescription: string;
    notConfiguredDescription: string;
    forbidden: string;
    retry: string;
    noSearchResults: string;
    startConversation: string;
    youPrefix: string;
    unnamedContact: string;
    noMessagesTitle: string;
    noMessagesDescription: string;
    threadLoading: string;
    threadLoadError: string;
    sendFailed: string;
    invalidMessage: string;
    attachImage: string;
    photoFromDevice: string;
    photoFromCamera: string;
    cameraPreview: string;
    capture: string;
    cancelCamera: string;
    cameraUnavailable: string;
    recordVoice: string;
    stopRecording: string;
    deleteRecording: string;
    recording: string;
    recorded: string;
    removeImage: string;
    imageLabel: string;
    voiceLabel: string;
    captionPlaceholder: string;
    openImage: string;
    attachmentUnavailable: string;
    /** A photo or recording deleted after 90 days (2026-12-24), shown wherever its record is. */
    fileExpired: string;
    messagesClosed: string;
    attachmentTooLarge: string;
    attachmentInvalid: string;
    voiceUnsupported: string;
    you: string;
    collapseList: string;
    expandList: string;
    backToList: string;
    unreadCount: string;
    messageActions: string;
    reply: string;
    cancelReply: string;
    copyText: string;
    copied: string;
    forward: string;
    forwardTitle: string;
    forwardDescription: string;
    forwardedLabel: string;
    forwarded: string;
    forwardPartial: string;
    forwardFailed: string;
    statusSending: string;
    statusSent: string;
    statusRead: string;
    notSent: string;
    discard: string;
    jumpToLatest: string;
    newMessages: string;
    locationLabel: string;
    openInMaps: string;
    locationShare: string;
    locationHint: string;
    locationSend: string;
    locationMine: string;
    locationPicked: string;
    locationLocating: string;
    locationAccuracy: string;
    locationDenied: string;
    locationUnavailable: string;
    /** Group chats, personal archive, Admin moderation (2026-12-22). */
    groupChat: Record<"newGroup" | "newGroupDescription" | "groupName" | "members" | "membersCount" | "memberCount" | "candidatesEmpty" | "candidatesLoading" | "selectedCount" | "tooMany" | "create" | "created" | "failed" | "groupLabel" | "join" | "joinHint" | "joined" | "leave" | "leaveConfirmTitle" | "leaveConfirmMessage" | "left" | "remove" | "removeConfirmTitle" | "removeConfirmMessage" | "addMembers" | "add" | "rename" | "renameSave" | "renamed" | "closeGroup" | "closeConfirmTitle" | "closeConfirmMessage" | "closedNotice" | "closedLabel" | "membersTitle" | "youMember" | "formerMember" | "eventCreated" | "eventJoined" | "eventAdded" | "eventRemoved" | "eventLeft" | "eventAutoRemoved" | "eventRenamed" | "eventArchived" | "editMessage" | "editTitle" | "editSave" | "edited" | "deleteMessage" | "deleteConfirmTitle" | "deleteConfirmMessage" | "deletedMessage" | "editedLabel" | "moderationFailed" | "chatActions" | "archive" | "unarchive" | "archivedSection" | "archivedTitle" | "archivedEmpty" | "backFromArchive" | "archivedDone" | "unarchivedDone" | "pin" | "unpin" | "pinnedDone" | "unpinnedDone" | "pinnedLabel" | "notAdmin", string>;
  };
  supportPage: {
    description: string;
    descriptionManage: string;
    newTicket: string;
    sourcePending: string;
    listTitle: string;
    listDescriptionOwn: string;
    listDescriptionAll: string;
    unreadCount: string;
    unreadLabel: string;
    searchLabel: string;
    searchPlaceholder: string;
    filtersLabel: string;
    loadErrorTitle: string;
    loadErrorDescription: string;
    notConfiguredDescription: string;
    retry: string;
    emptyTitle: string;
    emptyDescription: string;
    emptyDescriptionAll: string;
    noResults: string;
    ticketNumber: string;
    unassigned: string;
    detailTitle: string;
    detailDescription: string;
    detailLoading: string;
    detailLoadError: string;
    noTicketTitle: string;
    noTicketDescription: string;
    noTicketDescriptionManage: string;
    newTitle: string;
    newDescription: string;
    subjectLabel: string;
    subjectPlaceholder: string;
    descriptionLabel: string;
    descriptionPlaceholder: string;
    attachLabel: string;
    attachmentsLabel: string;
    attachHint: string;
    removeAttachment: string;
    openImage: string;
    imageUnavailable: string;
    submit: string;
    submitting: string;
    cancel: string;
    you: string;
    requester: string;
    createdAt: string;
    assignee: string;
    manageLabel: string;
    statusLabel: string;
    assignLabel: string;
    reopen: string;
    closeTicket: string;
    closeConfirm: string;
    closeConfirmYes: string;
    supportTeam: string;
    eventStatus: string;
    eventAssigned: string;
    eventUnassigned: string;
    replyLabel: string;
    replyPlaceholder: string;
    sendReply: string;
    sending: string;
    resolvedNotice: string;
    closedNotice: string;
    closedNoticeManage: string;
    viewAll: string;
    filters: Record<TicketFilter, string>;
    statuses: Record<SupportStatus, string>;
    errors: Record<SupportError, string>;
  };
  auth: {
    loginIdentifier: string;
    loginIdentifierPlaceholder: string;
    emailOrPhone: string;
    emailOrPhonePlaceholder: string;
    fullName: string;
    fullNamePlaceholder: string;
    email: string;
    password: string;
    showPassword: string;
    hidePassword: string;
    confirmPassword: string;
    newPassword: string;
    emailPlaceholder: string;
    forgotPassword: string;
    rememberMe: string;
    /** Under the empty password field when this device keeps the password. */
    passwordKept: string;
    forgetAccount: string;
    passwordHelpTitle: string;
    /** Recovery: who asks, then the one-time code an Admin or the Developer sends. */
    recovery: Record<"description" | "request" | "codeTitle" | "codeDescription" | "account" | "code" | "codePlaceholder" | "codeHint" | "submit" | "noCode" | "again" | "sentAgain" | "changeAccount" | "askAgain"
      /** After three requests from this device: {time} left. */
      | "wait", string>;
    backToLogin: string;
    resetTitle: string;
    resetDescription: string;
    savePassword: string;
    pending: string;
    signOut: string;
    registration: {
      title: string;
      description: string;
      submit: string;
      previewNextStep: string;
      backToLogin: string;
      note: string;
      approvalNote: string;
      /** Agreement to the terms. `agree` is said beside the box and opens their page. */
      terms: Record<"agree" | "title" | "arabicOnly", string>;
    };
    login: {
      title: string;
      description: string;
      submit: string;
      accountNote: string;
      createAccount: string;
    };
    notices: {
      signedOut: string;
      passwordUpdated: string;
    };
    errors: Record<AuthErrorCode, string>;
  };
  accountReview: {
    /** People who ask for a code (askedAt, codeUntil: {time}). */
    recovery: Readonly<Record<"title" | "hint" | "askedAt" | "codeUntil" | "noPhone" | "unavailable" | "create" | "createAgain" | "refuse" | "refuseMessage", string>
      & { results: Record<RecoveryRefuseResult, string> }>;
    title: string;
    description: string;
    empty: string;
    unavailable: string;
    name: string;
    username: string;
    contact: string;
    email: string;
    requestedRole: string;
    requestedAt: string;
    decision: string;
    assignRole: string;
    approve: string;
    reject: string;
    rejectConfirm: string;
    approved: string;
    rejected: string;
    inProgress: string;
    notConfigured: string;
    errors: Record<RegistrationReviewError, string>;
  };
  notificationsCenter: {
    title: string;
    description: string;
    operationalTitle: string;
    operationalDescription: string;
    urgentLabel: string;
    urgentDescription: string;
    stateLabels: Record<"read" | "unread", string>;
    /** Urgent item whose alarm repeats until it is opened or marked read on its own. */
    alarm: { label: string; stop: string };
    categories: Record<NotificationCategory, string>;
    periods: Record<NotificationPeriod, string>;
    emptyTitle: string;
    emptyDescription: string;
    loadError: string;
    /** {name}: the sender. */
    messageTitle: string;
    /** {count} unread messages from {name}. */
    messagesTitle: string;
    /** {days}: days without an update. */
    staleSupportTitle: string;
    /** A trip started (monitoring department, user decision 2026-12-17). */
    tripStarted: { title: string; track: string; maintenance: string; flagged: string; driver: string; destination: string };
    /** Assigned task alerts. {name}: who started / completed it, or the responsible person; {deadline}: the due date. */
    taskAlerts: Record<"started" | "completed" | "late" | "lateMine", string>;
    /** A new task for the reader as responsible or backup person (its description is shown under it). */
    taskAssignedTitle: string;
    /** {deadline}: a task's due date (description line). */
    taskDue: string;
    /** To a new account, once. {name}: its owner. */
    welcome: Readonly<{ title: string; hint: string }>;
    /** Password recovery: `asked` and `own` to the account's owner, `request` and `done` ({name}) to the Admins. */
    recovery: Record<"asked" | "askedHint" | "request" | "requestHint" | "own" | "ownHint" | "done" | "doneHint", string>;
    /** A notification the Admin writes for chosen roles or for everyone (2026-12-27). {count}: people. */
    announce: Readonly<{
      button: string; title: string; description: string;
      titleLabel: string; titlePlaceholder: string; bodyLabel: string; bodyPlaceholder: string;
      audience: string; everyone: string; people: string;
      priority: string; normal: string; normalHint: string; urgent: string; urgentHint: string;
      send: string; sendTo: string; sending: string; sent: string; cancel: string;
      errors: Record<"title" | "body" | "audience" | "nobody" | "forbidden" | "failed", string>;
    }>;
    /** Sidebar badges. {count}: unread notifications / messages. */
    unreadBadge: string;
    unreadMessagesBadge: string;
    /** Alert sound switch on the notifications page. */
    sound: Readonly<{ label: string; on: string; off: string; hint: string }>;
    /** {number}: the ticket number. A ticket created by someone else, not opened yet. */
    ticketNewTitle: string;
    /** {number}: a reply or status change on a ticket the reader follows. */
    ticketActivityTitle: string;
  };
};
