export type UserRole = 'officer' | 'supervisor' | 'admin';

export interface User {
  id: string;
  displayId?: string;
  name: string;
  email?: string;
  role: UserRole;
  status?: string;
  checkPostId?: string;
}

export type CheckPostStatus = 'active' | 'inactive';

export type CheckPostCategory =
  | 'Static Surveillance'
  | 'Highway'
  | 'Inter-District'
  | 'Border'
  | 'Town Entry';

export interface CheckPost {
  id: string;
  displayId?: string;
  code?: string;
  name: string;
  lat: number;
  lng: number;
  policeStation: string;
  category: CheckPostCategory;
  status: CheckPostStatus;
  officerIds: string[];
}

export interface Person {
  name: string;
  phone?: string;
  idType?: string;
  idNumber?: string;
}

export type DocumentType = 'licence' | 'rc' | 'insurance' | 'other';

export type DocumentStatus = 'verified' | 'missing' | 'expired' | 'mismatch';

export interface DocumentCheck {
  type: DocumentType;
  number: string;
  expiryDate?: string;
  status: DocumentStatus;
  remarks?: string;
  attachmentIds?: string[];
}

export type VehicleType =
  | 'Car'
  | 'SUV'
  | 'Two-Wheeler'
  | 'Auto-Rickshaw'
  | 'Goods Carrier'
  | 'Truck'
  | 'Bus'
  | 'Other';

export type InspectionResult = 'cleared' | 'document_issue' | 'suspected';

export type InspectionIssueType = 'document_issue' | IncidentCategory;

export interface Inspection {
  id: string;
  displayId?: string;
  refNo: string;
  checkPostId: string;
  officerId: string;
  createdAt: string;
  vehicleNo: string;
  vehicleType: VehicleType;
  make: string;
  driver: Person;
  passengers: Person[];
  purpose: string;
  destination: string;
  documents: DocumentCheck[];
  cashAmount: number;
  cashPurpose?: string;
  goods: string;
  photos: string[];
  photoIds?: string[];
  videoId?: string;
  issues?: InspectionIssueType[];
  issueDescription?: string;
  overrideReason?: string;
  remarks: string;
  result: InspectionResult;
}

export type IncidentCategory = 'cash' | 'liquor' | 'drugs' | 'weapons' | 'other';

export type IncidentStatus =
  | 'reported'
  | 'acknowledged'
  | 'investigating'
  | 'closed';

export interface TimelineEntry {
  time: string;
  userId: string;
  action: string;
  note?: string;
}

export interface Incident {
  id: string;
  displayId?: string;
  inspectionId: string;
  checkPostId: string;
  category: IncidentCategory;
  description: string;
  evidence: string[];
  status: IncidentStatus;
  assignedTo?: string;
  createdAt: string;
  timeline: TimelineEntry[];
}

export interface SharedData {
  checkPosts: CheckPost[];
  inspections: Inspection[];
  incidents: Incident[];
}

export const CHECK_POST_CATEGORIES: CheckPostCategory[] = [
  'Static Surveillance',
  'Highway',
  'Inter-District',
  'Border',
  'Town Entry',
];

export const VEHICLE_TYPES: VehicleType[] = [
  'Car',
  'SUV',
  'Two-Wheeler',
  'Auto-Rickshaw',
  'Goods Carrier',
  'Truck',
  'Bus',
  'Other',
];

export const DOCUMENT_TYPES: { value: DocumentType; label: string }[] = [
  { value: 'licence', label: 'Driving Licence' },
  { value: 'rc', label: 'RC Book' },
  { value: 'insurance', label: 'Insurance' },
  { value: 'other', label: 'Other Permit' },
];

export const DOCUMENT_STATUSES: DocumentStatus[] = [
  'verified',
  'missing',
  'expired',
  'mismatch',
];

export const INCIDENT_CATEGORIES: { value: IncidentCategory; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'liquor', label: 'Liquor' },
  { value: 'drugs', label: 'Drugs' },
  { value: 'weapons', label: 'Weapons' },
  { value: 'other', label: 'Other' },
];

export const INSPECTION_ISSUE_TYPES: {
  value: InspectionIssueType;
  label: string;
}[] = [
  { value: 'document_issue', label: 'Document issue' },
  { value: 'cash', label: 'Cash' },
  { value: 'liquor', label: 'Liquor' },
  { value: 'drugs', label: 'Drugs' },
  { value: 'weapons', label: 'Weapons' },
  { value: 'other', label: 'Other' },
];

export const INCIDENT_STATUSES: { value: IncidentStatus; label: string }[] = [
  { value: 'reported', label: 'Reported' },
  { value: 'acknowledged', label: 'Acknowledged' },
  { value: 'investigating', label: 'Investigating' },
  { value: 'closed', label: 'Closed' },
];
