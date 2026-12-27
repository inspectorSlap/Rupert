export interface FamilyMember {
  name:     string;
  relation: string;
  notes?:   string;
}

export interface StaticProfile {
  dob?:           string;
  homeAddress?:   string;
  homeCity:       string;
  timezone:       string;
  familyMembers:  FamilyMember[];
  personalityNotes?: string;
  updatedAt?:     any;
}

export interface Role {
  title:       string;
  company:     string;
  startDate?:  string;
  endDate?:    string;
  description?: string;
}

export interface Venture {
  name:        string;
  key:         string;
  role:        string;
  description: string;
  url?:        string;
  status:      'active' | 'past' | 'building';
}

export interface Project {
  name:        string;
  key:         string;
  description: string;
  tech?:       string[];
  url?:        string;
  status:      'active' | 'building' | 'shipped';
}

export interface WorkProfile {
  currentRoles:  Role[];
  previousRoles: Role[];
  ventures:      Venture[];
  projects:      Project[];
  techStack:     string[];
  skills:        string[];
  updatedAt?:    any;
}

export interface Book {
  title:   string;
  author?: string;
  notes?:  string;
}

export interface PersonalProfile {
  hobbies:        string[];
  interests:      string[];
  favoriteBooks:  Book[];
  favoriteMovies: string[];
  creativeWork?:  Record<string, string>;
  updatedAt?:     any;
}

export type LearningCategory =
  | 'communication'
  | 'preference'
  | 'pattern'
  | 'correction'
  | 'observation'
  | 'timing';

export interface LearningEntry {
  id?:                string;
  source:             'rupert' | typeof import('./settings').settings.learningSource;
  category:           LearningCategory;
  content:            string;
  confidence:         number;
  flaggedForRemoval:  boolean;
  createdAt?:         any;
  updatedAt?:         any;
}
