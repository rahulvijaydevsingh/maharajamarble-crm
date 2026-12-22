export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.15"
  }
  public: {
    Tables: {
      activity_log: {
        Row: {
          activity_category: string
          activity_timestamp: string
          activity_type: string
          attachments: Json | null
          color: string | null
          created_at: string
          customer_id: string | null
          description: string | null
          icon: string | null
          id: string
          is_editable: boolean
          is_manual: boolean
          lead_id: string | null
          metadata: Json | null
          related_entity_id: string | null
          related_entity_type: string | null
          title: string
          updated_at: string
          user_id: string | null
          user_name: string
        }
        ComputedFields: never
        Insert: {
          activity_category?: string
          activity_timestamp?: string
          activity_type: string
          attachments?: Json | null
          color?: string | null
          created_at?: string
          customer_id?: string | null
          description?: string | null
          icon?: string | null
          id?: string
          is_editable?: boolean
          is_manual?: boolean
          lead_id?: string | null
          metadata?: Json | null
          related_entity_id?: string | null
          related_entity_type?: string | null
          title: string
          updated_at?: string
          user_id?: string | null
          user_name?: string
        }
        Update: {
          activity_category?: string
          activity_timestamp?: string
          activity_type?: string
          attachments?: Json | null
          color?: string | null
          created_at?: string
          customer_id?: string | null
          description?: string | null
          icon?: string | null
          id?: string
          is_editable?: boolean
          is_manual?: boolean
          lead_id?: string | null
          metadata?: Json | null
          related_entity_id?: string | null
          related_entity_type?: string | null
          title?: string
          updated_at?: string
          user_id?: string | null
          user_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "activity_log_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "activity_log_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
        ]
      }
      announcement_reads: {
        Row: {
          announcement_id: string
          id: string
          read_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          announcement_id: string
          id?: string
          read_at?: string
          user_id: string
        }
        Update: {
          announcement_id?: string
          id?: string
          read_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "announcement_reads_announcement_id_fkey"
            columns: ["announcement_id"]
            isOneToOne: false
            referencedRelation: "announcements"
            referencedColumns: ["id"]
          },
        ]
      }
      announcements: {
        Row: {
          content: string
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          is_pinned: boolean
          priority: string
          published_at: string | null
          scheduled_at: string | null
          target_audience: string
          target_roles: string[] | null
          target_user_ids: string[] | null
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          content: string
          created_at?: string
          created_by: string
          id?: string
          is_active?: boolean
          is_pinned?: boolean
          priority?: string
          published_at?: string | null
          scheduled_at?: string | null
          target_audience?: string
          target_roles?: string[] | null
          target_user_ids?: string[] | null
          title: string
          updated_at?: string
        }
        Update: {
          content?: string
          created_at?: string
          created_by?: string
          id?: string
          is_active?: boolean
          is_pinned?: boolean
          priority?: string
          published_at?: string | null
          scheduled_at?: string | null
          target_audience?: string
          target_roles?: string[] | null
          target_user_ids?: string[] | null
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      api_keys: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          key_hash: string
          key_prefix: string
          last_used_at: string | null
          name: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          key_hash: string
          key_prefix: string
          last_used_at?: string | null
          name?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          key_hash?: string
          key_prefix?: string
          last_used_at?: string | null
          name?: string
          user_id?: string
        }
        Relationships: []
      }
      api_rate_limits: {
        Row: {
          id: string
          key_id: string
          request_count: number
          window_start: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          key_id: string
          request_count?: number
          window_start: string
        }
        Update: {
          id?: string
          key_id?: string
          request_count?: number
          window_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "api_rate_limits_key_id_fkey"
            columns: ["key_id"]
            isOneToOne: false
            referencedRelation: "api_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      attendance_records: {
        Row: {
          clock_in: string | null
          clock_in_flag: string | null
          clock_in_latitude: number | null
          clock_in_longitude: number | null
          clock_in_photo_url: string | null
          clock_in_verified: boolean | null
          clock_out: string | null
          clock_out_flag: string | null
          clock_out_latitude: number | null
          clock_out_longitude: number | null
          clock_out_photo_url: string | null
          clock_out_verified: boolean | null
          created_at: string
          created_by: string | null
          date: string
          id: string
          notes: string | null
          overtime_hours: number | null
          staff_id: string
          status: string
          total_hours: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          clock_in?: string | null
          clock_in_flag?: string | null
          clock_in_latitude?: number | null
          clock_in_longitude?: number | null
          clock_in_photo_url?: string | null
          clock_in_verified?: boolean | null
          clock_out?: string | null
          clock_out_flag?: string | null
          clock_out_latitude?: number | null
          clock_out_longitude?: number | null
          clock_out_photo_url?: string | null
          clock_out_verified?: boolean | null
          created_at?: string
          created_by?: string | null
          date: string
          id?: string
          notes?: string | null
          overtime_hours?: number | null
          staff_id: string
          status?: string
          total_hours?: number | null
          updated_at?: string
        }
        Update: {
          clock_in?: string | null
          clock_in_flag?: string | null
          clock_in_latitude?: number | null
          clock_in_longitude?: number | null
          clock_in_photo_url?: string | null
          clock_in_verified?: boolean | null
          clock_out?: string | null
          clock_out_flag?: string | null
          clock_out_latitude?: number | null
          clock_out_longitude?: number | null
          clock_out_photo_url?: string | null
          clock_out_verified?: boolean | null
          created_at?: string
          created_by?: string | null
          date?: string
          id?: string
          notes?: string | null
          overtime_hours?: number | null
          staff_id?: string
          status?: string
          total_hours?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "attendance_records_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      automation_executions: {
        Row: {
          actions_attempted: number | null
          actions_failed: number | null
          actions_succeeded: number | null
          created_by: string
          entity_id: string
          entity_type: string
          error_details: string | null
          execution_duration_ms: number | null
          execution_log: Json | null
          id: string
          rule_id: string
          status: string
          trigger_timestamp: string
        }
        ComputedFields: never
        Insert: {
          actions_attempted?: number | null
          actions_failed?: number | null
          actions_succeeded?: number | null
          created_by?: string
          entity_id: string
          entity_type: string
          error_details?: string | null
          execution_duration_ms?: number | null
          execution_log?: Json | null
          id?: string
          rule_id: string
          status?: string
          trigger_timestamp?: string
        }
        Update: {
          actions_attempted?: number | null
          actions_failed?: number | null
          actions_succeeded?: number | null
          created_by?: string
          entity_id?: string
          entity_type?: string
          error_details?: string | null
          execution_duration_ms?: number | null
          execution_log?: Json | null
          id?: string
          rule_id?: string
          status?: string
          trigger_timestamp?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_executions_rule_id_fkey"
            columns: ["rule_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      automation_rule_executions_tracking: {
        Row: {
          entity_id: string
          execution_count: number | null
          id: string
          last_executed: string
          rule_id: string
        }
        ComputedFields: never
        Insert: {
          entity_id: string
          execution_count?: number | null
          id?: string
          last_executed?: string
          rule_id: string
        }
        Update: {
          entity_id?: string
          execution_count?: number | null
          id?: string
          last_executed?: string
          rule_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_rule_executions_tracking_rule_id_fkey"
            columns: ["rule_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      automation_rules: {
        Row: {
          actions: NonNullable<Json>
          active_days: string[] | null
          active_time_end: string | null
          active_time_start: string | null
          created_at: string
          created_by: string
          description: string | null
          entity_type: string
          exclude_conditions: Json | null
          execution_limit: string | null
          execution_order: number | null
          id: string
          is_active: boolean
          last_triggered: string | null
          max_executions: number | null
          rule_name: string
          trigger_config: NonNullable<Json>
          trigger_type: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          actions?: NonNullable<Json>
          active_days?: string[] | null
          active_time_end?: string | null
          active_time_start?: string | null
          created_at?: string
          created_by?: string
          description?: string | null
          entity_type: string
          exclude_conditions?: Json | null
          execution_limit?: string | null
          execution_order?: number | null
          id?: string
          is_active?: boolean
          last_triggered?: string | null
          max_executions?: number | null
          rule_name: string
          trigger_config?: NonNullable<Json>
          trigger_type: string
          updated_at?: string
        }
        Update: {
          actions?: NonNullable<Json>
          active_days?: string[] | null
          active_time_end?: string | null
          active_time_start?: string | null
          created_at?: string
          created_by?: string
          description?: string | null
          entity_type?: string
          exclude_conditions?: Json | null
          execution_limit?: string | null
          execution_order?: number | null
          id?: string
          is_active?: boolean
          last_triggered?: string | null
          max_executions?: number | null
          rule_name?: string
          trigger_config?: NonNullable<Json>
          trigger_type?: string
          updated_at?: string
        }
        Relationships: []
      }
      automation_settings: {
        Row: {
          created_at: string
          id: string
          setting_key: string
          setting_value: NonNullable<Json>
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          setting_key: string
          setting_value: NonNullable<Json>
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          setting_key?: string
          setting_value?: NonNullable<Json>
          updated_at?: string
        }
        Relationships: []
      }
      automation_templates: {
        Row: {
          actions: NonNullable<Json>
          created_at: string
          description: string | null
          entity_type: string
          id: string
          is_system: boolean | null
          template_name: string
          trigger_config: NonNullable<Json>
          trigger_type: string
        }
        ComputedFields: never
        Insert: {
          actions?: NonNullable<Json>
          created_at?: string
          description?: string | null
          entity_type: string
          id?: string
          is_system?: boolean | null
          template_name: string
          trigger_config?: NonNullable<Json>
          trigger_type: string
        }
        Update: {
          actions?: NonNullable<Json>
          created_at?: string
          description?: string | null
          entity_type?: string
          id?: string
          is_system?: boolean | null
          template_name?: string
          trigger_config?: NonNullable<Json>
          trigger_type?: string
        }
        Relationships: []
      }
      backup_deletion_log: {
        Row: {
          backup_created_at: string | null
          backup_job_id: string | null
          backup_tier: string | null
          deleted_at: string
          deleted_by: string
          deletion_reason: string
          files_deleted: string[]
          id: string
        }
        ComputedFields: never
        Insert: {
          backup_created_at?: string | null
          backup_job_id?: string | null
          backup_tier?: string | null
          deleted_at?: string
          deleted_by: string
          deletion_reason: string
          files_deleted?: string[]
          id?: string
        }
        Update: {
          backup_created_at?: string | null
          backup_job_id?: string | null
          backup_tier?: string | null
          deleted_at?: string
          deleted_by?: string
          deletion_reason?: string
          files_deleted?: string[]
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "backup_deletion_log_backup_job_id_fkey"
            columns: ["backup_job_id"]
            isOneToOne: false
            referencedRelation: "backup_jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      backup_jobs: {
        Row: {
          attempt_count: number
          backup_tier: string | null
          checksum_sha256: string | null
          completed_at: string | null
          created_at: string
          duration_ms: number | null
          error_message: string | null
          finalizing_lease_expires_at: string | null
          finalizing_lease_token: string | null
          id: string
          include_files: boolean
          include_modules: string[]
          integrity_status: string
          is_pinned: boolean
          manifest_path: string | null
          pinned_at: string | null
          pinned_by: string | null
          progress: NonNullable<Json>
          pruned_at: string | null
          requested_by: string
          started_at: string | null
          status: string
          storage_prefix: string | null
          table_count: number | null
          tables_completed: string[]
          tables_to_export: string[] | null
          total_size_bytes: number | null
          updated_at: string
          zip_path: string | null
        }
        ComputedFields: never
        Insert: {
          attempt_count?: number
          backup_tier?: string | null
          checksum_sha256?: string | null
          completed_at?: string | null
          created_at?: string
          duration_ms?: number | null
          error_message?: string | null
          finalizing_lease_expires_at?: string | null
          finalizing_lease_token?: string | null
          id?: string
          include_files?: boolean
          include_modules: string[]
          integrity_status?: string
          is_pinned?: boolean
          manifest_path?: string | null
          pinned_at?: string | null
          pinned_by?: string | null
          progress?: NonNullable<Json>
          pruned_at?: string | null
          requested_by: string
          started_at?: string | null
          status?: string
          storage_prefix?: string | null
          table_count?: number | null
          tables_completed?: string[]
          tables_to_export?: string[] | null
          total_size_bytes?: number | null
          updated_at?: string
          zip_path?: string | null
        }
        Update: {
          attempt_count?: number
          backup_tier?: string | null
          checksum_sha256?: string | null
          completed_at?: string | null
          created_at?: string
          duration_ms?: number | null
          error_message?: string | null
          finalizing_lease_expires_at?: string | null
          finalizing_lease_token?: string | null
          id?: string
          include_files?: boolean
          include_modules?: string[]
          integrity_status?: string
          is_pinned?: boolean
          manifest_path?: string | null
          pinned_at?: string | null
          pinned_by?: string | null
          progress?: NonNullable<Json>
          pruned_at?: string | null
          requested_by?: string
          started_at?: string | null
          status?: string
          storage_prefix?: string | null
          table_count?: number | null
          tables_completed?: string[]
          tables_to_export?: string[] | null
          total_size_bytes?: number | null
          updated_at?: string
          zip_path?: string | null
        }
        Relationships: []
      }
      backup_retention_settings: {
        Row: {
          cron_secret: string
          daily_keep: number
          id: boolean
          is_enabled: boolean
          monthly_keep: number
          updated_at: string | null
          updated_by: string | null
          weekly_keep: number
        }
        ComputedFields: never
        Insert: {
          cron_secret?: string
          daily_keep?: number
          id?: boolean
          is_enabled?: boolean
          monthly_keep?: number
          updated_at?: string | null
          updated_by?: string | null
          weekly_keep?: number
        }
        Update: {
          cron_secret?: string
          daily_keep?: number
          id?: boolean
          is_enabled?: boolean
          monthly_keep?: number
          updated_at?: string | null
          updated_by?: string | null
          weekly_keep?: number
        }
        Relationships: []
      }
      company_settings: {
        Row: {
          address: string | null
          city: string | null
          created_at: string
          email: string | null
          gstin: string | null
          id: string
          logo_url: string | null
          name: string
          phone: string | null
          pincode: string | null
          quotation_terms_and_conditions: string | null
          state: string | null
          updated_at: string
          website: string | null
        }
        ComputedFields: never
        Insert: {
          address?: string | null
          city?: string | null
          created_at?: string
          email?: string | null
          gstin?: string | null
          id?: string
          logo_url?: string | null
          name?: string
          phone?: string | null
          pincode?: string | null
          quotation_terms_and_conditions?: string | null
          state?: string | null
          updated_at?: string
          website?: string | null
        }
        Update: {
          address?: string | null
          city?: string | null
          created_at?: string
          email?: string | null
          gstin?: string | null
          id?: string
          logo_url?: string | null
          name?: string
          phone?: string | null
          pincode?: string | null
          quotation_terms_and_conditions?: string | null
          state?: string | null
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      control_panel_option_values: {
        Row: {
          color: string | null
          created_at: string
          field_id: string
          id: string
          is_active: boolean
          is_default: boolean
          is_system_reserved: boolean
          label: string
          sort_order: number
          updated_at: string
          value: string
        }
        ComputedFields: never
        Insert: {
          color?: string | null
          created_at?: string
          field_id: string
          id?: string
          is_active?: boolean
          is_default?: boolean
          is_system_reserved?: boolean
          label: string
          sort_order?: number
          updated_at?: string
          value: string
        }
        Update: {
          color?: string | null
          created_at?: string
          field_id?: string
          id?: string
          is_active?: boolean
          is_default?: boolean
          is_system_reserved?: boolean
          label?: string
          sort_order?: number
          updated_at?: string
          value?: string
        }
        Relationships: [
          {
            foreignKeyName: "control_panel_option_values_field_id_fkey"
            columns: ["field_id"]
            isOneToOne: false
            referencedRelation: "control_panel_options"
            referencedColumns: ["id"]
          },
        ]
      }
      control_panel_options: {
        Row: {
          allow_colors: boolean
          created_at: string
          display_name: string
          field_name: string
          id: string
          module_name: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          allow_colors?: boolean
          created_at?: string
          display_name: string
          field_name: string
          id?: string
          module_name: string
          updated_at?: string
        }
        Update: {
          allow_colors?: boolean
          created_at?: string
          display_name?: string
          field_name?: string
          id?: string
          module_name?: string
          updated_at?: string
        }
        Relationships: []
      }
      conversations: {
        Row: {
          created_at: string
          id: string
          last_message_at: string | null
          participant_1: string
          participant_2: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          last_message_at?: string | null
          participant_1: string
          participant_2: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          last_message_at?: string | null
          participant_1?: string
          participant_2?: string
          updated_at?: string
        }
        Relationships: []
      }
      crm_backups_legacy: {
        Row: {
          created_at: string
          created_by: string
          formats: NonNullable<Json>
          id: string
          include_modules: NonNullable<Json>
          json_file_path: string | null
          log: Json | null
          result_summary: Json | null
          status: string
          xlsx_file_path: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string
          formats?: NonNullable<Json>
          id?: string
          include_modules?: NonNullable<Json>
          json_file_path?: string | null
          log?: Json | null
          result_summary?: Json | null
          status?: string
          xlsx_file_path?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string
          formats?: NonNullable<Json>
          id?: string
          include_modules?: NonNullable<Json>
          json_file_path?: string | null
          log?: Json | null
          result_summary?: Json | null
          status?: string
          xlsx_file_path?: string | null
        }
        Relationships: []
      }
      crm_restores_legacy: {
        Row: {
          created_at: string
          created_by: string
          id: string
          include_modules: NonNullable<Json>
          log: Json | null
          mode: string
          result_summary: Json | null
          source_backup_id: string | null
          source_file_path: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string
          id?: string
          include_modules?: NonNullable<Json>
          log?: Json | null
          mode?: string
          result_summary?: Json | null
          source_backup_id?: string | null
          source_file_path?: string | null
          status?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          include_modules?: NonNullable<Json>
          log?: Json | null
          mode?: string
          result_summary?: Json | null
          source_backup_id?: string | null
          source_file_path?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "crm_restores_source_backup_id_fkey"
            columns: ["source_backup_id"]
            isOneToOne: false
            referencedRelation: "crm_backups_legacy"
            referencedColumns: ["id"]
          },
        ]
      }
      custom_role_permissions: {
        Row: {
          created_at: string
          id: string
          permissions: string[]
          role: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          permissions?: string[]
          role: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          permissions?: string[]
          role?: string
          updated_at?: string
        }
        Relationships: []
      }
      customer_attachment_access_log: {
        Row: {
          action: string
          actor_id: string | null
          actor_name: string | null
          attachment_id: string | null
          created_at: string
          customer_id: string | null
          detail: Json | null
          id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_id?: string | null
          actor_name?: string | null
          attachment_id?: string | null
          created_at?: string
          customer_id?: string | null
          detail?: Json | null
          id?: string
        }
        Update: {
          action?: string
          actor_id?: string | null
          actor_name?: string | null
          attachment_id?: string | null
          created_at?: string
          customer_id?: string | null
          detail?: Json | null
          id?: string
        }
        Relationships: []
      }
      customer_secure_attachments: {
        Row: {
          created_at: string
          customer_id: string
          file_iv: string
          file_name: string
          file_size: number
          id: string
          key_version: number
          mime_type: string
          source_lead_attachment_id: string | null
          source_lead_id: string | null
          storage_path: string
          updated_at: string
          uploaded_by: string | null
          uploaded_by_name: string | null
          wrapped_dek: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_id: string
          file_iv: string
          file_name: string
          file_size: number
          id?: string
          key_version: number
          mime_type: string
          source_lead_attachment_id?: string | null
          source_lead_id?: string | null
          storage_path: string
          updated_at?: string
          uploaded_by?: string | null
          uploaded_by_name?: string | null
          wrapped_dek: string
        }
        Update: {
          created_at?: string
          customer_id?: string
          file_iv?: string
          file_name?: string
          file_size?: number
          id?: string
          key_version?: number
          mime_type?: string
          source_lead_attachment_id?: string | null
          source_lead_id?: string | null
          storage_path?: string
          updated_at?: string
          uploaded_by?: string | null
          uploaded_by_name?: string | null
          wrapped_dek?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_secure_attachments_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      customers: {
        Row: {
          additional_contacts: NonNullable<Json>
          address: string | null
          alternate_phone: string | null
          assigned_to: string
          bill_number: string | null
          city: string | null
          company_name: string | null
          created_at: string
          created_by: string
          created_from_lead_id: string | null
          customer_type: string
          email: string | null
          id: string
          industry: string | null
          is_repeat_customer: boolean | null
          kit_status: string | null
          kit_subscription_id: string | null
          last_follow_up: string | null
          last_purchase: string | null
          lead_id: string | null
          materials_purchased: string[]
          name: string
          next_follow_up: string | null
          notes: string | null
          original_lead_id: string | null
          pending_followups: string[]
          phone: string
          priority: number
          profession: string | null
          quantity_purchased: number | null
          quantity_unit: string
          referred_by: string | null
          referred_by_professional_id: string | null
          site_plus_code: string | null
          source: string | null
          status: string
          total_orders: number | null
          total_spent: number | null
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          additional_contacts?: NonNullable<Json>
          address?: string | null
          alternate_phone?: string | null
          assigned_to: string
          bill_number?: string | null
          city?: string | null
          company_name?: string | null
          created_at?: string
          created_by?: string
          created_from_lead_id?: string | null
          customer_type?: string
          email?: string | null
          id?: string
          industry?: string | null
          is_repeat_customer?: boolean | null
          kit_status?: string | null
          kit_subscription_id?: string | null
          last_follow_up?: string | null
          last_purchase?: string | null
          lead_id?: string | null
          materials_purchased?: string[]
          name: string
          next_follow_up?: string | null
          notes?: string | null
          original_lead_id?: string | null
          pending_followups?: string[]
          phone: string
          priority?: number
          profession?: string | null
          quantity_purchased?: number | null
          quantity_unit?: string
          referred_by?: string | null
          referred_by_professional_id?: string | null
          site_plus_code?: string | null
          source?: string | null
          status?: string
          total_orders?: number | null
          total_spent?: number | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          additional_contacts?: NonNullable<Json>
          address?: string | null
          alternate_phone?: string | null
          assigned_to?: string
          bill_number?: string | null
          city?: string | null
          company_name?: string | null
          created_at?: string
          created_by?: string
          created_from_lead_id?: string | null
          customer_type?: string
          email?: string | null
          id?: string
          industry?: string | null
          is_repeat_customer?: boolean | null
          kit_status?: string | null
          kit_subscription_id?: string | null
          last_follow_up?: string | null
          last_purchase?: string | null
          lead_id?: string | null
          materials_purchased?: string[]
          name?: string
          next_follow_up?: string | null
          notes?: string | null
          original_lead_id?: string | null
          pending_followups?: string[]
          phone?: string
          priority?: number
          profession?: string | null
          quantity_purchased?: number | null
          quantity_unit?: string
          referred_by?: string | null
          referred_by_professional_id?: string | null
          site_plus_code?: string | null
          source?: string | null
          status?: string
          total_orders?: number | null
          total_spent?: number | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customers_created_from_lead_id_fkey"
            columns: ["created_from_lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customers_kit_subscription_id_fkey"
            columns: ["kit_subscription_id"]
            isOneToOne: false
            referencedRelation: "kit_subscriptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customers_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customers_referred_by_professional_id_fkey"
            columns: ["referred_by_professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
        ]
      }
      entity_attachments: {
        Row: {
          created_at: string
          entity_id: string
          entity_type: string
          file_name: string
          file_path: string | null
          file_size: number | null
          id: string
          mime_type: string | null
          source_id: string | null
          source_label: string | null
          source_type: string | null
          storage_missing: boolean
          uploaded_by: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          entity_id: string
          entity_type: string
          file_name: string
          file_path?: string | null
          file_size?: number | null
          id?: string
          mime_type?: string | null
          source_id?: string | null
          source_label?: string | null
          source_type?: string | null
          storage_missing?: boolean
          uploaded_by?: string
        }
        Update: {
          created_at?: string
          entity_id?: string
          entity_type?: string
          file_name?: string
          file_path?: string | null
          file_size?: number | null
          id?: string
          mime_type?: string | null
          source_id?: string | null
          source_label?: string | null
          source_type?: string | null
          storage_missing?: boolean
          uploaded_by?: string
        }
        Relationships: []
      }
      kit_outcomes: {
        Row: {
          created_at: string | null
          display_order: number | null
          id: string
          is_positive: boolean | null
          label: string
          requires_followup: boolean | null
          updated_at: string | null
          value: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          display_order?: number | null
          id?: string
          is_positive?: boolean | null
          label: string
          requires_followup?: boolean | null
          updated_at?: string | null
          value: string
        }
        Update: {
          created_at?: string | null
          display_order?: number | null
          id?: string
          is_positive?: boolean | null
          label?: string
          requires_followup?: boolean | null
          updated_at?: string | null
          value?: string
        }
        Relationships: []
      }
      kit_presets: {
        Row: {
          created_at: string | null
          created_by: string
          default_cycle_behavior: string | null
          description: string | null
          id: string
          is_active: boolean | null
          name: string
          touch_sequence: NonNullable<Json>
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          created_by: string
          default_cycle_behavior?: string | null
          description?: string | null
          id?: string
          is_active?: boolean | null
          name: string
          touch_sequence?: NonNullable<Json>
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          created_by?: string
          default_cycle_behavior?: string | null
          description?: string | null
          id?: string
          is_active?: boolean | null
          name?: string
          touch_sequence?: NonNullable<Json>
          updated_at?: string | null
        }
        Relationships: []
      }
      kit_subscriptions: {
        Row: {
          assigned_to: string
          completed_at: string | null
          created_at: string | null
          created_by: string
          current_step: number | null
          custom_touch_sequence: Json | null
          cycle_count: number | null
          entity_id: string
          entity_type: string
          id: string
          max_cycles: number | null
          pause_reason: string | null
          pause_until: string | null
          preset_id: string | null
          skip_weekends: boolean | null
          started_at: string | null
          status: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          assigned_to: string
          completed_at?: string | null
          created_at?: string | null
          created_by: string
          current_step?: number | null
          custom_touch_sequence?: Json | null
          cycle_count?: number | null
          entity_id: string
          entity_type: string
          id?: string
          max_cycles?: number | null
          pause_reason?: string | null
          pause_until?: string | null
          preset_id?: string | null
          skip_weekends?: boolean | null
          started_at?: string | null
          status?: string
          updated_at?: string | null
        }
        Update: {
          assigned_to?: string
          completed_at?: string | null
          created_at?: string | null
          created_by?: string
          current_step?: number | null
          custom_touch_sequence?: Json | null
          cycle_count?: number | null
          entity_id?: string
          entity_type?: string
          id?: string
          max_cycles?: number | null
          pause_reason?: string | null
          pause_until?: string | null
          preset_id?: string | null
          skip_weekends?: boolean | null
          started_at?: string | null
          status?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "kit_subscriptions_preset_id_fkey"
            columns: ["preset_id"]
            isOneToOne: false
            referencedRelation: "kit_presets"
            referencedColumns: ["id"]
          },
        ]
      }
      kit_touch_methods: {
        Row: {
          created_at: string | null
          display_order: number | null
          icon: string | null
          id: string
          is_active: boolean | null
          label: string
          updated_at: string | null
          value: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          display_order?: number | null
          icon?: string | null
          id?: string
          is_active?: boolean | null
          label: string
          updated_at?: string | null
          value: string
        }
        Update: {
          created_at?: string | null
          display_order?: number | null
          icon?: string | null
          id?: string
          is_active?: boolean | null
          label?: string
          updated_at?: string | null
          value?: string
        }
        Relationships: []
      }
      kit_touches: {
        Row: {
          assigned_to: string
          completed_at: string | null
          created_at: string | null
          id: string
          linked_reminder_id: string | null
          linked_task_id: string | null
          method: string
          original_scheduled_date: string | null
          outcome: string | null
          outcome_notes: string | null
          reschedule_count: number | null
          scheduled_date: string
          scheduled_time: string | null
          sequence_index: number
          snoozed_until: string | null
          status: string
          subscription_id: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          assigned_to: string
          completed_at?: string | null
          created_at?: string | null
          id?: string
          linked_reminder_id?: string | null
          linked_task_id?: string | null
          method: string
          original_scheduled_date?: string | null
          outcome?: string | null
          outcome_notes?: string | null
          reschedule_count?: number | null
          scheduled_date: string
          scheduled_time?: string | null
          sequence_index: number
          snoozed_until?: string | null
          status?: string
          subscription_id: string
          updated_at?: string | null
        }
        Update: {
          assigned_to?: string
          completed_at?: string | null
          created_at?: string | null
          id?: string
          linked_reminder_id?: string | null
          linked_task_id?: string | null
          method?: string
          original_scheduled_date?: string | null
          outcome?: string | null
          outcome_notes?: string | null
          reschedule_count?: number | null
          scheduled_date?: string
          scheduled_time?: string | null
          sequence_index?: number
          snoozed_until?: string | null
          status?: string
          subscription_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "kit_touches_linked_reminder_id_fkey"
            columns: ["linked_reminder_id"]
            isOneToOne: false
            referencedRelation: "reminders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kit_touches_linked_task_id_fkey"
            columns: ["linked_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kit_touches_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "kit_subscriptions"
            referencedColumns: ["id"]
          },
        ]
      }
      lead_collaboration_requests: {
        Row: {
          created_at: string
          id: string
          lead_id: string
          message: string | null
          requester_name: string
          requester_user_id: string
          reviewed_at: string | null
          reviewed_by_name: string | null
          reviewed_by_user_id: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          lead_id: string
          message?: string | null
          requester_name: string
          requester_user_id: string
          reviewed_at?: string | null
          reviewed_by_name?: string | null
          reviewed_by_user_id?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          lead_id?: string
          message?: string | null
          requester_name?: string
          requester_user_id?: string
          reviewed_at?: string | null
          reviewed_by_name?: string | null
          reviewed_by_user_id?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lead_collaboration_requests_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lead_collaboration_requests_requester_user_id_fkey"
            columns: ["requester_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lead_collaboration_requests_reviewed_by_user_id_fkey"
            columns: ["reviewed_by_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      lead_collaborators: {
        Row: {
          added_by_name: string
          added_by_user_id: string | null
          created_at: string
          id: string
          lead_id: string
          role_tag: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          added_by_name: string
          added_by_user_id?: string | null
          created_at?: string
          id?: string
          lead_id: string
          role_tag?: string
          user_id: string
        }
        Update: {
          added_by_name?: string
          added_by_user_id?: string | null
          created_at?: string
          id?: string
          lead_id?: string
          role_tag?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lead_collaborators_added_by_user_id_fkey"
            columns: ["added_by_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lead_collaborators_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lead_collaborators_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      lead_lost_reasons: {
        Row: {
          cooling_off_days: number | null
          created_at: string | null
          id: string
          is_active: boolean | null
          reason_key: string
          reason_label: string
          sort_order: number | null
        }
        ComputedFields: never
        Insert: {
          cooling_off_days?: number | null
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          reason_key: string
          reason_label: string
          sort_order?: number | null
        }
        Update: {
          cooling_off_days?: number | null
          created_at?: string | null
          id?: string
          is_active?: boolean | null
          reason_key?: string
          reason_label?: string
          sort_order?: number | null
        }
        Relationships: []
      }
      lead_professionals: {
        Row: {
          contact_designation: string | null
          created_at: string
          id: string
          is_primary_contact: boolean
          lead_id: string
          professional_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          contact_designation?: string | null
          created_at?: string
          id?: string
          is_primary_contact?: boolean
          lead_id: string
          professional_id: string
          updated_at?: string
        }
        Update: {
          contact_designation?: string | null
          created_at?: string
          id?: string
          is_primary_contact?: boolean
          lead_id?: string
          professional_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lead_professionals_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lead_professionals_professional_id_fkey"
            columns: ["professional_id"]
            isOneToOne: false
            referencedRelation: "professionals"
            referencedColumns: ["id"]
          },
        ]
      }
      leads: {
        Row: {
          additional_contacts: Json | null
          address: string | null
          alternate_phone: string | null
          assigned_to: string
          construction_stage: string | null
          converted_at: string | null
          converted_to_customer_id: string | null
          cooling_off_due_date: string | null
          created_at: string
          created_by: string
          created_from_customer_id: string | null
          deleted_at: string | null
          deleted_by: string | null
          designation: string
          email: string | null
          estimated_quantity: number | null
          firm_name: string | null
          id: string
          import_batch_id: string | null
          import_method: string | null
          is_converted: boolean | null
          kit_status: string | null
          kit_subscription_id: string | null
          last_follow_up: string | null
          lost_approved_by: string | null
          lost_at: string | null
          lost_reason: string | null
          lost_reason_notes: string | null
          material_interests: string[] | null
          name: string
          next_follow_up: string | null
          notes: string | null
          pending_lost_since: string | null
          phone: string
          previous_lead_id: string | null
          previous_phone_match: boolean | null
          previous_status: string | null
          priority: number
          referred_by: Json | null
          site_location: string | null
          site_photo_url: string | null
          site_plus_code: string | null
          source: string
          status: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          additional_contacts?: Json | null
          address?: string | null
          alternate_phone?: string | null
          assigned_to: string
          construction_stage?: string | null
          converted_at?: string | null
          converted_to_customer_id?: string | null
          cooling_off_due_date?: string | null
          created_at?: string
          created_by?: string
          created_from_customer_id?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          designation?: string
          email?: string | null
          estimated_quantity?: number | null
          firm_name?: string | null
          id?: string
          import_batch_id?: string | null
          import_method?: string | null
          is_converted?: boolean | null
          kit_status?: string | null
          kit_subscription_id?: string | null
          last_follow_up?: string | null
          lost_approved_by?: string | null
          lost_at?: string | null
          lost_reason?: string | null
          lost_reason_notes?: string | null
          material_interests?: string[] | null
          name: string
          next_follow_up?: string | null
          notes?: string | null
          pending_lost_since?: string | null
          phone: string
          previous_lead_id?: string | null
          previous_phone_match?: boolean | null
          previous_status?: string | null
          priority?: number
          referred_by?: Json | null
          site_location?: string | null
          site_photo_url?: string | null
          site_plus_code?: string | null
          source?: string
          status?: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          additional_contacts?: Json | null
          address?: string | null
          alternate_phone?: string | null
          assigned_to?: string
          construction_stage?: string | null
          converted_at?: string | null
          converted_to_customer_id?: string | null
          cooling_off_due_date?: string | null
          created_at?: string
          created_by?: string
          created_from_customer_id?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          designation?: string
          email?: string | null
          estimated_quantity?: number | null
          firm_name?: string | null
          id?: string
          import_batch_id?: string | null
          import_method?: string | null
          is_converted?: boolean | null
          kit_status?: string | null
          kit_subscription_id?: string | null
          last_follow_up?: string | null
          lost_approved_by?: string | null
          lost_at?: string | null
          lost_reason?: string | null
          lost_reason_notes?: string | null
          material_interests?: string[] | null
          name?: string
          next_follow_up?: string | null
          notes?: string | null
          pending_lost_since?: string | null
          phone?: string
          previous_lead_id?: string | null
          previous_phone_match?: boolean | null
          previous_status?: string | null
          priority?: number
          referred_by?: Json | null
          site_location?: string | null
          site_photo_url?: string | null
          site_plus_code?: string | null
          source?: string
          status?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "leads_converted_to_customer_id_fkey"
            columns: ["converted_to_customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leads_created_from_customer_id_fkey"
            columns: ["created_from_customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leads_kit_subscription_id_fkey"
            columns: ["kit_subscription_id"]
            isOneToOne: false
            referencedRelation: "kit_subscriptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leads_previous_lead_id_fkey"
            columns: ["previous_lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
        ]
      }
      leave_balances: {
        Row: {
          carry_forward: number
          created_at: string
          id: string
          leave_type: string
          remaining: number
          staff_id: string
          total_allowed: number
          updated_at: string
          used: number
          year: number
        }
        ComputedFields: never
        Insert: {
          carry_forward?: number
          created_at?: string
          id?: string
          leave_type?: string
          remaining?: number
          staff_id: string
          total_allowed?: number
          updated_at?: string
          used?: number
          year: number
        }
        Update: {
          carry_forward?: number
          created_at?: string
          id?: string
          leave_type?: string
          remaining?: number
          staff_id?: string
          total_allowed?: number
          updated_at?: string
          used?: number
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "leave_balances_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      leave_requests: {
        Row: {
          admin_comment: string | null
          approved_at: string | null
          approved_by: string | null
          created_at: string
          document_url: string | null
          end_date: string
          half_day_type: string | null
          id: string
          leave_type: string
          reason: string | null
          rejection_reason: string | null
          staff_id: string
          start_date: string
          status: string
          total_days: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          admin_comment?: string | null
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          document_url?: string | null
          end_date: string
          half_day_type?: string | null
          id?: string
          leave_type?: string
          reason?: string | null
          rejection_reason?: string | null
          staff_id: string
          start_date: string
          status?: string
          total_days?: number
          updated_at?: string
        }
        Update: {
          admin_comment?: string | null
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          document_url?: string | null
          end_date?: string
          half_day_type?: string | null
          id?: string
          leave_type?: string
          reason?: string | null
          rejection_reason?: string | null
          staff_id?: string
          start_date?: string
          status?: string
          total_days?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "leave_requests_approved_by_fkey"
            columns: ["approved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leave_requests_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          content: string
          conversation_id: string
          created_at: string
          delivered_at: string | null
          file_name: string | null
          file_size: number | null
          file_url: string | null
          id: string
          is_deleted: boolean
          is_edited: boolean
          message_type: string
          read_at: string | null
          read_by: string[] | null
          reply_to_id: string | null
          sender_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          content: string
          conversation_id: string
          created_at?: string
          delivered_at?: string | null
          file_name?: string | null
          file_size?: number | null
          file_url?: string | null
          id?: string
          is_deleted?: boolean
          is_edited?: boolean
          message_type?: string
          read_at?: string | null
          read_by?: string[] | null
          reply_to_id?: string | null
          sender_id: string
          updated_at?: string
        }
        Update: {
          content?: string
          conversation_id?: string
          created_at?: string
          delivered_at?: string | null
          file_name?: string | null
          file_size?: number | null
          file_url?: string | null
          id?: string
          is_deleted?: boolean
          is_edited?: boolean
          message_type?: string
          read_at?: string | null
          read_by?: string[] | null
          reply_to_id?: string | null
          sender_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_reply_to_id_fkey"
            columns: ["reply_to_id"]
            isOneToOne: false
            referencedRelation: "messages"
            referencedColumns: ["id"]
          },
        ]
      }
      notifications: {
        Row: {
          action_url: string | null
          created_at: string
          entity_id: string | null
          entity_type: string | null
          id: string
          is_dismissed: boolean | null
          is_read: boolean | null
          message: string | null
          priority: string | null
          related_automation_rule_id: string | null
          title: string
          type: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          action_url?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          is_dismissed?: boolean | null
          is_read?: boolean | null
          message?: string | null
          priority?: string | null
          related_automation_rule_id?: string | null
          title: string
          type?: string | null
          user_id: string
        }
        Update: {
          action_url?: string | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          is_dismissed?: boolean | null
          is_read?: boolean | null
          message?: string | null
          priority?: string | null
          related_automation_rule_id?: string | null
          title?: string
          type?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_related_automation_rule_id_fkey"
            columns: ["related_automation_rule_id"]
            isOneToOne: false
            referencedRelation: "automation_rules"
            referencedColumns: ["id"]
          },
        ]
      }
      performance_targets: {
        Row: {
          created_at: string | null
          id: string
          metric_key: string
          notes: string | null
          period: string
          set_by: string | null
          staff_id: string | null
          target_value: number
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: string
          metric_key: string
          notes?: string | null
          period: string
          set_by?: string | null
          staff_id?: string | null
          target_value: number
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          id?: string
          metric_key?: string
          notes?: string | null
          period?: string
          set_by?: string | null
          staff_id?: string | null
          target_value?: number
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "performance_targets_set_by_fkey"
            columns: ["set_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "performance_targets_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      performance_trigger_log: {
        Row: {
          actions_fired: Json | null
          automation_rule_id: string | null
          fired_at: string | null
          id: string
          staff_id: string | null
          threshold_value: number | null
          trigger_metric: string | null
          trigger_value: number | null
        }
        ComputedFields: never
        Insert: {
          actions_fired?: Json | null
          automation_rule_id?: string | null
          fired_at?: string | null
          id?: string
          staff_id?: string | null
          threshold_value?: number | null
          trigger_metric?: string | null
          trigger_value?: number | null
        }
        Update: {
          actions_fired?: Json | null
          automation_rule_id?: string | null
          fired_at?: string | null
          id?: string
          staff_id?: string | null
          threshold_value?: number | null
          trigger_metric?: string | null
          trigger_value?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "performance_trigger_log_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      professionals: {
        Row: {
          added_by: string | null
          added_via_lead_id: string | null
          address: string | null
          alternate_phone: string | null
          assigned_to: string
          city: string | null
          created_at: string
          created_by: string
          email: string | null
          firm_name: string | null
          id: string
          import_batch_id: string | null
          kit_status: string | null
          kit_subscription_id: string | null
          last_follow_up: string | null
          name: string
          next_follow_up: string | null
          notes: string | null
          phone: string
          priority: number
          professional_type: string
          rating: number | null
          referred_by: Json | null
          service_category: string | null
          site_plus_code: string | null
          status: string
          total_projects: number | null
          updated_at: string
          updated_by: string | null
          verified: boolean
          verified_at: string | null
          verified_by: string | null
        }
        ComputedFields: never
        Insert: {
          added_by?: string | null
          added_via_lead_id?: string | null
          address?: string | null
          alternate_phone?: string | null
          assigned_to: string
          city?: string | null
          created_at?: string
          created_by?: string
          email?: string | null
          firm_name?: string | null
          id?: string
          import_batch_id?: string | null
          kit_status?: string | null
          kit_subscription_id?: string | null
          last_follow_up?: string | null
          name: string
          next_follow_up?: string | null
          notes?: string | null
          phone: string
          priority?: number
          professional_type?: string
          rating?: number | null
          referred_by?: Json | null
          service_category?: string | null
          site_plus_code?: string | null
          status?: string
          total_projects?: number | null
          updated_at?: string
          updated_by?: string | null
          verified?: boolean
          verified_at?: string | null
          verified_by?: string | null
        }
        Update: {
          added_by?: string | null
          added_via_lead_id?: string | null
          address?: string | null
          alternate_phone?: string | null
          assigned_to?: string
          city?: string | null
          created_at?: string
          created_by?: string
          email?: string | null
          firm_name?: string | null
          id?: string
          import_batch_id?: string | null
          kit_status?: string | null
          kit_subscription_id?: string | null
          last_follow_up?: string | null
          name?: string
          next_follow_up?: string | null
          notes?: string | null
          phone?: string
          priority?: number
          professional_type?: string
          rating?: number | null
          referred_by?: Json | null
          service_category?: string | null
          site_plus_code?: string | null
          status?: string
          total_projects?: number | null
          updated_at?: string
          updated_by?: string | null
          verified?: boolean
          verified_at?: string | null
          verified_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "professionals_kit_subscription_id_fkey"
            columns: ["kit_subscription_id"]
            isOneToOne: false
            referencedRelation: "kit_subscriptions"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          can_delete_leads: boolean | null
          created_at: string | null
          email: string | null
          full_name: string | null
          id: string
          is_active: boolean | null
          phone: string | null
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          can_delete_leads?: boolean | null
          created_at?: string | null
          email?: string | null
          full_name?: string | null
          id: string
          is_active?: boolean | null
          phone?: string | null
          updated_at?: string | null
        }
        Update: {
          avatar_url?: string | null
          can_delete_leads?: boolean | null
          created_at?: string | null
          email?: string | null
          full_name?: string | null
          id?: string
          is_active?: boolean | null
          phone?: string | null
          updated_at?: string | null
        }
        Relationships: []
      }
      public_holidays: {
        Row: {
          created_at: string
          date: string
          id: string
          is_optional: boolean | null
          name: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          date: string
          id?: string
          is_optional?: boolean | null
          name: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          date?: string
          id?: string
          is_optional?: boolean | null
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
      quotation_attachments: {
        Row: {
          created_at: string
          file_name: string
          file_path: string
          file_size: number | null
          file_type: string | null
          id: string
          quotation_id: string
          uploaded_by: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          file_name: string
          file_path: string
          file_size?: number | null
          file_type?: string | null
          id?: string
          quotation_id: string
          uploaded_by?: string
        }
        Update: {
          created_at?: string
          file_name?: string
          file_path?: string
          file_size?: number | null
          file_type?: string | null
          id?: string
          quotation_id?: string
          uploaded_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "quotation_attachments_quotation_id_fkey"
            columns: ["quotation_id"]
            isOneToOne: false
            referencedRelation: "quotations"
            referencedColumns: ["id"]
          },
        ]
      }
      quotation_items: {
        Row: {
          amount: number
          created_at: string
          description: string | null
          id: string
          item_name: string
          quantity: number
          quotation_id: string
          rate: number
          sort_order: number
          unit: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount?: number
          created_at?: string
          description?: string | null
          id?: string
          item_name: string
          quantity?: number
          quotation_id: string
          rate?: number
          sort_order?: number
          unit?: string
          updated_at?: string
        }
        Update: {
          amount?: number
          created_at?: string
          description?: string | null
          id?: string
          item_name?: string
          quantity?: number
          quotation_id?: string
          rate?: number
          sort_order?: number
          unit?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "quotation_items_quotation_id_fkey"
            columns: ["quotation_id"]
            isOneToOne: false
            referencedRelation: "quotations"
            referencedColumns: ["id"]
          },
        ]
      }
      quotations: {
        Row: {
          assigned_to: string
          client_address: string | null
          client_email: string | null
          client_id: string | null
          client_name: string
          client_phone: string | null
          client_type: string
          created_at: string
          created_by: string
          freight_amount: number
          freight_taxable: boolean
          gst_amount: number
          gst_percentage: number
          id: string
          notes: string | null
          quotation_date: string
          quotation_number: string
          status: string
          subtotal: number
          terms_and_conditions: string | null
          total: number
          updated_at: string
          valid_until: string | null
        }
        ComputedFields: never
        Insert: {
          assigned_to: string
          client_address?: string | null
          client_email?: string | null
          client_id?: string | null
          client_name: string
          client_phone?: string | null
          client_type?: string
          created_at?: string
          created_by?: string
          freight_amount?: number
          freight_taxable?: boolean
          gst_amount?: number
          gst_percentage?: number
          id?: string
          notes?: string | null
          quotation_date?: string
          quotation_number: string
          status?: string
          subtotal?: number
          terms_and_conditions?: string | null
          total?: number
          updated_at?: string
          valid_until?: string | null
        }
        Update: {
          assigned_to?: string
          client_address?: string | null
          client_email?: string | null
          client_id?: string | null
          client_name?: string
          client_phone?: string | null
          client_type?: string
          created_at?: string
          created_by?: string
          freight_amount?: number
          freight_taxable?: boolean
          gst_amount?: number
          gst_percentage?: number
          id?: string
          notes?: string | null
          quotation_date?: string
          quotation_number?: string
          status?: string
          subtotal?: number
          terms_and_conditions?: string | null
          total?: number
          updated_at?: string
          valid_until?: string | null
        }
        Relationships: []
      }
      reminders: {
        Row: {
          assigned_to: string
          created_at: string
          created_by: string
          description: string | null
          entity_id: string
          entity_type: string
          id: string
          is_auto_task_reminder: boolean
          is_dismissed: boolean
          is_recurring: boolean
          is_snoozed: boolean
          recurrence_end_date: string | null
          recurrence_pattern: string | null
          reminder_datetime: string
          snooze_until: string | null
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          assigned_to: string
          created_at?: string
          created_by?: string
          description?: string | null
          entity_id: string
          entity_type: string
          id?: string
          is_auto_task_reminder?: boolean
          is_dismissed?: boolean
          is_recurring?: boolean
          is_snoozed?: boolean
          recurrence_end_date?: string | null
          recurrence_pattern?: string | null
          reminder_datetime: string
          snooze_until?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string
          created_at?: string
          created_by?: string
          description?: string | null
          entity_id?: string
          entity_type?: string
          id?: string
          is_auto_task_reminder?: boolean
          is_dismissed?: boolean
          is_recurring?: boolean
          is_snoozed?: boolean
          recurrence_end_date?: string | null
          recurrence_pattern?: string | null
          reminder_datetime?: string
          snooze_until?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      salary_records: {
        Row: {
          base_salary: number | null
          bonuses: number | null
          created_at: string
          days_absent: number | null
          days_leave: number | null
          days_lwp: number | null
          days_present: number | null
          deductions: number | null
          finalized_at: string | null
          finalized_by: string | null
          generated_at: string | null
          generated_by: string | null
          id: string
          manual_additions: Json | null
          manual_deductions: Json | null
          month: number
          net_salary: number | null
          notes: string | null
          overtime_pay: number | null
          staff_id: string
          status: string
          total_working_days: number | null
          updated_at: string
          year: number
        }
        ComputedFields: never
        Insert: {
          base_salary?: number | null
          bonuses?: number | null
          created_at?: string
          days_absent?: number | null
          days_leave?: number | null
          days_lwp?: number | null
          days_present?: number | null
          deductions?: number | null
          finalized_at?: string | null
          finalized_by?: string | null
          generated_at?: string | null
          generated_by?: string | null
          id?: string
          manual_additions?: Json | null
          manual_deductions?: Json | null
          month: number
          net_salary?: number | null
          notes?: string | null
          overtime_pay?: number | null
          staff_id: string
          status?: string
          total_working_days?: number | null
          updated_at?: string
          year: number
        }
        Update: {
          base_salary?: number | null
          bonuses?: number | null
          created_at?: string
          days_absent?: number | null
          days_leave?: number | null
          days_lwp?: number | null
          days_present?: number | null
          deductions?: number | null
          finalized_at?: string | null
          finalized_by?: string | null
          generated_at?: string | null
          generated_by?: string | null
          id?: string
          manual_additions?: Json | null
          manual_deductions?: Json | null
          month?: number
          net_salary?: number | null
          notes?: string | null
          overtime_pay?: number | null
          staff_id?: string
          status?: string
          total_working_days?: number | null
          updated_at?: string
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "salary_records_generated_by_fkey"
            columns: ["generated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "salary_records_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      saved_filter_monitoring: {
        Row: {
          count_trend: string | null
          created_at: string
          current_count: number | null
          filter_id: string
          has_active_triggers: boolean | null
          id: string
          last_checked: string | null
          last_count_change: string | null
          previous_count: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          count_trend?: string | null
          created_at?: string
          current_count?: number | null
          filter_id: string
          has_active_triggers?: boolean | null
          id?: string
          last_checked?: string | null
          last_count_change?: string | null
          previous_count?: number | null
          updated_at?: string
        }
        Update: {
          count_trend?: string | null
          created_at?: string
          current_count?: number | null
          filter_id?: string
          has_active_triggers?: boolean | null
          id?: string
          last_checked?: string | null
          last_count_change?: string | null
          previous_count?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "saved_filter_monitoring_filter_id_fkey"
            columns: ["filter_id"]
            isOneToOne: false
            referencedRelation: "saved_filters"
            referencedColumns: ["id"]
          },
        ]
      }
      saved_filters: {
        Row: {
          created_at: string
          created_by: string
          entity_type: string
          filter_config: NonNullable<Json>
          id: string
          is_default: boolean
          is_shared: boolean
          name: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string
          entity_type?: string
          filter_config?: NonNullable<Json>
          id?: string
          is_default?: boolean
          is_shared?: boolean
          name: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string
          entity_type?: string
          filter_config?: NonNullable<Json>
          id?: string
          is_default?: boolean
          is_shared?: boolean
          name?: string
          updated_at?: string
        }
        Relationships: []
      }
      staff_activity_log: {
        Row: {
          action_description: string | null
          action_type: string
          created_at: string
          entity_id: string | null
          entity_type: string | null
          id: string
          ip_address: string | null
          metadata: Json | null
          user_agent: string | null
          user_email: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          action_description?: string | null
          action_type: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          ip_address?: string | null
          metadata?: Json | null
          user_agent?: string | null
          user_email: string
          user_id: string
        }
        Update: {
          action_description?: string | null
          action_type?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          ip_address?: string | null
          metadata?: Json | null
          user_agent?: string | null
          user_email?: string
          user_id?: string
        }
        Relationships: []
      }
      staff_hr_settings: {
        Row: {
          base_salary: number | null
          camera_required: boolean | null
          created_at: string
          gps_mode: string
          gps_radius_meters: number | null
          gps_required: boolean | null
          id: string
          location_retention_days: number
          office_latitude: number | null
          office_longitude: number | null
          overtime_rate: number | null
          pf_applicable: boolean | null
          photo_retention_days: number
          salary_effective_from: string | null
          salary_type: string
          shift_end: string | null
          shift_start: string | null
          staff_id: string
          store_location: boolean
          store_photos: boolean
          updated_at: string
          work_days: string[] | null
        }
        ComputedFields: never
        Insert: {
          base_salary?: number | null
          camera_required?: boolean | null
          created_at?: string
          gps_mode?: string
          gps_radius_meters?: number | null
          gps_required?: boolean | null
          id?: string
          location_retention_days?: number
          office_latitude?: number | null
          office_longitude?: number | null
          overtime_rate?: number | null
          pf_applicable?: boolean | null
          photo_retention_days?: number
          salary_effective_from?: string | null
          salary_type?: string
          shift_end?: string | null
          shift_start?: string | null
          staff_id: string
          store_location?: boolean
          store_photos?: boolean
          updated_at?: string
          work_days?: string[] | null
        }
        Update: {
          base_salary?: number | null
          camera_required?: boolean | null
          created_at?: string
          gps_mode?: string
          gps_radius_meters?: number | null
          gps_required?: boolean | null
          id?: string
          location_retention_days?: number
          office_latitude?: number | null
          office_longitude?: number | null
          overtime_rate?: number | null
          pf_applicable?: boolean | null
          photo_retention_days?: number
          salary_effective_from?: string | null
          salary_type?: string
          shift_end?: string | null
          shift_start?: string | null
          staff_id?: string
          store_location?: boolean
          store_photos?: boolean
          updated_at?: string
          work_days?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "staff_hr_settings_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      staff_performance_notes: {
        Row: {
          created_at: string | null
          created_by: string | null
          id: string
          is_visible_to_staff: boolean | null
          metric_key: string | null
          metric_value: number | null
          note: string
          note_type: string | null
          period_ref: string | null
          staff_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          created_by?: string | null
          id?: string
          is_visible_to_staff?: boolean | null
          metric_key?: string | null
          metric_value?: number | null
          note: string
          note_type?: string | null
          period_ref?: string | null
          staff_id: string
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          id?: string
          is_visible_to_staff?: boolean | null
          metric_key?: string | null
          metric_value?: number | null
          note?: string
          note_type?: string | null
          period_ref?: string | null
          staff_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "staff_performance_notes_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "staff_performance_notes_staff_id_fkey"
            columns: ["staff_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      system_settings: {
        Row: {
          created_at: string
          default_reminders_enabled: boolean
          hr_module_enabled: boolean
          hr_module_toggled_at: string | null
          hr_module_toggled_by: string | null
          id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          default_reminders_enabled?: boolean
          hr_module_enabled?: boolean
          hr_module_toggled_at?: string | null
          hr_module_toggled_by?: string | null
          id?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          default_reminders_enabled?: boolean
          hr_module_enabled?: boolean
          hr_module_toggled_at?: string | null
          hr_module_toggled_by?: string | null
          id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "system_settings_hr_module_toggled_by_fkey"
            columns: ["hr_module_toggled_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      task_activity_log: {
        Row: {
          created_at: string
          event_type: string
          id: string
          metadata: NonNullable<Json>
          notes: string | null
          task_id: string
          user_id: string | null
          user_name: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          event_type: string
          id?: string
          metadata?: NonNullable<Json>
          notes?: string | null
          task_id: string
          user_id?: string | null
          user_name?: string
        }
        Update: {
          created_at?: string
          event_type?: string
          id?: string
          metadata?: NonNullable<Json>
          notes?: string | null
          task_id?: string
          user_id?: string | null
          user_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_activity_log_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_completion_templates: {
        Row: {
          created_at: string
          default_completion_status: string | null
          default_next_action_payload: Json | null
          default_next_action_type: string | null
          default_outcome: string | null
          id: string
          is_active: boolean
          name: string
          sort_order: number
          task_type: string
          template_notes: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          default_completion_status?: string | null
          default_next_action_payload?: Json | null
          default_next_action_type?: string | null
          default_outcome?: string | null
          id?: string
          is_active?: boolean
          name: string
          sort_order?: number
          task_type: string
          template_notes: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          default_completion_status?: string | null
          default_next_action_payload?: Json | null
          default_next_action_type?: string | null
          default_outcome?: string | null
          id?: string
          is_active?: boolean
          name?: string
          sort_order?: number
          task_type?: string
          template_notes?: string
          updated_at?: string
        }
        Relationships: []
      }
      task_snooze_history: {
        Row: {
          created_at: string
          created_by: string
          id: string
          original_due_date: string
          original_due_time: string | null
          snooze_reason: string | null
          snoozed_until: string
          task_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string
          id?: string
          original_due_date: string
          original_due_time?: string | null
          snooze_reason?: string | null
          snoozed_until: string
          task_id: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          original_due_date?: string
          original_due_time?: string | null
          snooze_reason?: string | null
          snoozed_until?: string
          task_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_snooze_history_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_subtasks: {
        Row: {
          assigned_to: string | null
          completed_at: string | null
          created_at: string
          id: string
          is_completed: boolean | null
          sort_order: number | null
          task_id: string
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          id?: string
          is_completed?: boolean | null
          sort_order?: number | null
          task_id: string
          title: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          id?: string
          is_completed?: boolean | null
          sort_order?: number | null
          task_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_subtasks_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      tasks: {
        Row: {
          actual_time_spent_minutes: number | null
          assigned_to: string
          attempt_count: number
          closed_at: string | null
          closed_by: string | null
          completed_at: string | null
          completion_key_points: Json | null
          completion_notes: string | null
          completion_outcome: string | null
          completion_status: string | null
          created_at: string
          created_by: string
          custom_reminder_at: string | null
          deal_ready: boolean
          deal_ready_at: string | null
          deleted_at: string | null
          deleted_by: string | null
          description: string | null
          due_date: string
          due_time: string | null
          id: string
          is_deleted: boolean
          is_recurring: boolean | null
          is_starred: boolean | null
          last_attempt_at: string | null
          lead_id: string | null
          max_attempts: number | null
          next_action_payload: Json | null
          next_action_type: string | null
          original_due_date: string | null
          parent_task_id: string | null
          priority: string
          recurrence_day_of_month: number | null
          recurrence_days_of_week: string[] | null
          recurrence_end_date: string | null
          recurrence_end_type: string | null
          recurrence_frequency: string | null
          recurrence_interval: number | null
          recurrence_month: number | null
          recurrence_occurrences_count: number | null
          recurrence_occurrences_limit: number | null
          recurrence_reset_from_completion: boolean | null
          related_entity_id: string | null
          related_entity_type: string | null
          reminded_at: string | null
          reminder: boolean | null
          reminder_offset_hours: number | null
          reminder_time: string | null
          reschedule_count: number
          reschedule_reason: string | null
          snooze_count: number
          snoozed_until: string | null
          status: string
          status_override: string | null
          status_override_at: string | null
          status_override_by: string | null
          status_override_reason: string | null
          suspended_at: string | null
          suspension_reason: string | null
          title: string
          type: string
          updated_at: string
          updated_by: string | null
        }
        ComputedFields: never
        Insert: {
          actual_time_spent_minutes?: number | null
          assigned_to: string
          attempt_count?: number
          closed_at?: string | null
          closed_by?: string | null
          completed_at?: string | null
          completion_key_points?: Json | null
          completion_notes?: string | null
          completion_outcome?: string | null
          completion_status?: string | null
          created_at?: string
          created_by?: string
          custom_reminder_at?: string | null
          deal_ready?: boolean
          deal_ready_at?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          due_date: string
          due_time?: string | null
          id?: string
          is_deleted?: boolean
          is_recurring?: boolean | null
          is_starred?: boolean | null
          last_attempt_at?: string | null
          lead_id?: string | null
          max_attempts?: number | null
          next_action_payload?: Json | null
          next_action_type?: string | null
          original_due_date?: string | null
          parent_task_id?: string | null
          priority?: string
          recurrence_day_of_month?: number | null
          recurrence_days_of_week?: string[] | null
          recurrence_end_date?: string | null
          recurrence_end_type?: string | null
          recurrence_frequency?: string | null
          recurrence_interval?: number | null
          recurrence_month?: number | null
          recurrence_occurrences_count?: number | null
          recurrence_occurrences_limit?: number | null
          recurrence_reset_from_completion?: boolean | null
          related_entity_id?: string | null
          related_entity_type?: string | null
          reminded_at?: string | null
          reminder?: boolean | null
          reminder_offset_hours?: number | null
          reminder_time?: string | null
          reschedule_count?: number
          reschedule_reason?: string | null
          snooze_count?: number
          snoozed_until?: string | null
          status?: string
          status_override?: string | null
          status_override_at?: string | null
          status_override_by?: string | null
          status_override_reason?: string | null
          suspended_at?: string | null
          suspension_reason?: string | null
          title: string
          type?: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          actual_time_spent_minutes?: number | null
          assigned_to?: string
          attempt_count?: number
          closed_at?: string | null
          closed_by?: string | null
          completed_at?: string | null
          completion_key_points?: Json | null
          completion_notes?: string | null
          completion_outcome?: string | null
          completion_status?: string | null
          created_at?: string
          created_by?: string
          custom_reminder_at?: string | null
          deal_ready?: boolean
          deal_ready_at?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          due_date?: string
          due_time?: string | null
          id?: string
          is_deleted?: boolean
          is_recurring?: boolean | null
          is_starred?: boolean | null
          last_attempt_at?: string | null
          lead_id?: string | null
          max_attempts?: number | null
          next_action_payload?: Json | null
          next_action_type?: string | null
          original_due_date?: string | null
          parent_task_id?: string | null
          priority?: string
          recurrence_day_of_month?: number | null
          recurrence_days_of_week?: string[] | null
          recurrence_end_date?: string | null
          recurrence_end_type?: string | null
          recurrence_frequency?: string | null
          recurrence_interval?: number | null
          recurrence_month?: number | null
          recurrence_occurrences_count?: number | null
          recurrence_occurrences_limit?: number | null
          recurrence_reset_from_completion?: boolean | null
          related_entity_id?: string | null
          related_entity_type?: string | null
          reminded_at?: string | null
          reminder?: boolean | null
          reminder_offset_hours?: number | null
          reminder_time?: string | null
          reschedule_count?: number
          reschedule_reason?: string | null
          snooze_count?: number
          snoozed_until?: string | null
          status?: string
          status_override?: string | null
          status_override_at?: string | null
          status_override_by?: string | null
          status_override_reason?: string | null
          suspended_at?: string | null
          suspension_reason?: string | null
          title?: string
          type?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tasks_closed_by_fkey"
            columns: ["closed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_parent_task_id_fkey"
            columns: ["parent_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      todo_items: {
        Row: {
          assigned_to: string | null
          completed_at: string | null
          converted_to_task_id: string | null
          created_at: string
          created_by: string
          due_date: string | null
          id: string
          is_completed: boolean | null
          is_starred: boolean | null
          list_id: string
          notes: string | null
          sort_order: number | null
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          assigned_to?: string | null
          completed_at?: string | null
          converted_to_task_id?: string | null
          created_at?: string
          created_by?: string
          due_date?: string | null
          id?: string
          is_completed?: boolean | null
          is_starred?: boolean | null
          list_id: string
          notes?: string | null
          sort_order?: number | null
          title: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          completed_at?: string | null
          converted_to_task_id?: string | null
          created_at?: string
          created_by?: string
          due_date?: string | null
          id?: string
          is_completed?: boolean | null
          is_starred?: boolean | null
          list_id?: string
          notes?: string | null
          sort_order?: number | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "todo_items_converted_to_task_id_fkey"
            columns: ["converted_to_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "todo_items_list_id_fkey"
            columns: ["list_id"]
            isOneToOne: false
            referencedRelation: "todo_lists"
            referencedColumns: ["id"]
          },
        ]
      }
      todo_lists: {
        Row: {
          color: string | null
          created_at: string
          created_by: string
          description: string | null
          icon: string | null
          id: string
          is_archived: boolean | null
          is_pinned: boolean | null
          is_shared: boolean | null
          name: string
          shared_with: string[] | null
          sort_order: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          color?: string | null
          created_at?: string
          created_by?: string
          description?: string | null
          icon?: string | null
          id?: string
          is_archived?: boolean | null
          is_pinned?: boolean | null
          is_shared?: boolean | null
          name: string
          shared_with?: string[] | null
          sort_order?: number | null
          updated_at?: string
        }
        Update: {
          color?: string | null
          created_at?: string
          created_by?: string
          description?: string | null
          icon?: string | null
          id?: string
          is_archived?: boolean | null
          is_pinned?: boolean | null
          is_shared?: boolean | null
          name?: string
          shared_with?: string[] | null
          sort_order?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string | null
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      user_settings: {
        Row: {
          avatar_url: string | null
          created_at: string
          first_name: string | null
          id: string
          last_name: string | null
          phone: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          created_at?: string
          first_name?: string | null
          id?: string
          last_name?: string | null
          phone?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          first_name?: string | null
          id?: string
          last_name?: string | null
          phone?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_status: {
        Row: {
          is_online: boolean
          last_seen: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          is_online?: boolean
          last_seen?: string
          user_id: string
        }
        Update: {
          is_online?: boolean
          last_seen?: string
          user_id?: string
        }
        Relationships: []
      }
      user_table_preferences: {
        Row: {
          column_config: NonNullable<Json>
          created_at: string
          id: string
          table_name: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          column_config?: NonNullable<Json>
          created_at?: string
          id?: string
          table_name: string
          updated_at?: string
          user_id: string
        }
        Update: {
          column_config?: NonNullable<Json>
          created_at?: string
          id?: string
          table_name?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      whatsapp_messages: {
        Row: {
          created_at: string
          customer_id: string | null
          error_message: string | null
          evolution_message_id: string | null
          id: string
          lead_id: string | null
          media_url: string | null
          message_body: string | null
          message_type: string
          recipient_name: string | null
          recipient_phone: string
          sent_at: string | null
          sent_by: string | null
          session_id: string | null
          status: string
          template_name: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_id?: string | null
          error_message?: string | null
          evolution_message_id?: string | null
          id?: string
          lead_id?: string | null
          media_url?: string | null
          message_body?: string | null
          message_type?: string
          recipient_name?: string | null
          recipient_phone: string
          sent_at?: string | null
          sent_by?: string | null
          session_id?: string | null
          status?: string
          template_name?: string | null
        }
        Update: {
          created_at?: string
          customer_id?: string | null
          error_message?: string | null
          evolution_message_id?: string | null
          id?: string
          lead_id?: string | null
          media_url?: string | null
          message_body?: string | null
          message_type?: string
          recipient_name?: string | null
          recipient_phone?: string
          sent_at?: string | null
          sent_by?: string | null
          session_id?: string | null
          status?: string
          template_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_messages_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_messages_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_messages_sent_by_fkey"
            columns: ["sent_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_messages_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_queue: {
        Row: {
          attempts: number | null
          created_at: string
          customer_id: string | null
          id: string
          is_bulk: boolean | null
          last_error: string | null
          lead_id: string | null
          media_url: string | null
          message_body: string | null
          message_type: string
          priority: number | null
          processed_at: string | null
          recipient_name: string | null
          recipient_phone: string
          scheduled_for: string
          session_id: string | null
          status: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number | null
          created_at?: string
          customer_id?: string | null
          id?: string
          is_bulk?: boolean | null
          last_error?: string | null
          lead_id?: string | null
          media_url?: string | null
          message_body?: string | null
          message_type?: string
          priority?: number | null
          processed_at?: string | null
          recipient_name?: string | null
          recipient_phone: string
          scheduled_for: string
          session_id?: string | null
          status?: string
        }
        Update: {
          attempts?: number | null
          created_at?: string
          customer_id?: string | null
          id?: string
          is_bulk?: boolean | null
          last_error?: string | null
          lead_id?: string | null
          media_url?: string | null
          message_body?: string | null
          message_type?: string
          priority?: number | null
          processed_at?: string | null
          recipient_name?: string | null
          recipient_phone?: string
          scheduled_for?: string
          session_id?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_queue_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_queue_lead_id_fkey"
            columns: ["lead_id"]
            isOneToOne: false
            referencedRelation: "leads"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "whatsapp_queue_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "whatsapp_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_sessions: {
        Row: {
          connected_at: string | null
          created_at: string
          id: string
          instance_name: string
          last_active_at: string | null
          phone_number: string | null
          session_type: string
          status: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          connected_at?: string | null
          created_at?: string
          id?: string
          instance_name: string
          last_active_at?: string | null
          phone_number?: string | null
          session_type?: string
          status?: string
          user_id: string
        }
        Update: {
          connected_at?: string | null
          created_at?: string
          id?: string
          instance_name?: string
          last_active_at?: string | null
          phone_number?: string | null
          session_type?: string
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "whatsapp_sessions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      whatsapp_settings: {
        Row: {
          auto_send_quotations: boolean
          auto_send_reminders: boolean
          bulk_instance_name: string | null
          daily_limit_bulk: number
          daily_limit_main: number
          delay_between_msgs_seconds: number
          evolution_api_url: string | null
          id: string
          module_enabled: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          auto_send_quotations?: boolean
          auto_send_reminders?: boolean
          bulk_instance_name?: string | null
          daily_limit_bulk?: number
          daily_limit_main?: number
          delay_between_msgs_seconds?: number
          evolution_api_url?: string | null
          id?: string
          module_enabled?: boolean
          updated_at?: string
        }
        Update: {
          auto_send_quotations?: boolean
          auto_send_reminders?: boolean
          bulk_instance_name?: string | null
          daily_limit_bulk?: number
          daily_limit_main?: number
          delay_between_msgs_seconds?: number
          evolution_api_url?: string | null
          id?: string
          module_enabled?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      widget_preferences: {
        Row: {
          id: string
          updated_at: string | null
          user_id: string
          view_type: string
          widgets: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          id?: string
          updated_at?: string | null
          user_id: string
          view_type: string
          widgets?: NonNullable<Json>
        }
        Update: {
          id?: string
          updated_at?: string | null
          user_id?: string
          view_type?: string
          widgets?: NonNullable<Json>
        }
        Relationships: [
          {
            foreignKeyName: "widget_preferences_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      work_delegations: {
        Row: {
          created_at: string
          created_by: string | null
          delegatee_id: string
          delegator_id: string
          end_date: string
          id: string
          reason: string | null
          start_date: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          delegatee_id: string
          delegator_id: string
          end_date: string
          id?: string
          reason?: string | null
          start_date: string
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          delegatee_id?: string
          delegator_id?: string
          end_date?: string
          id?: string
          reason?: string | null
          start_date?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "work_delegations_delegatee_id_fkey"
            columns: ["delegatee_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_delegations_delegator_id_fkey"
            columns: ["delegator_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      append_lead_material_interests: {
        Args: { p_lead_id: string; p_materials: string[] }
        Returns: Json
      }
      can_actor_blind_drop_on_lead: {
        Args: { p_lead_id: string }
        Returns: boolean
      }
      can_cleanup_unreferenced_cross_owner_upload: {
        Args: { p_path: string }
        Returns: boolean
      }
      can_manage_customer_attachments: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      can_view_linked_professional: {
        Args: { p_professional_id: string }
        Returns: boolean
      }
      check_active_lead_phone_duplicate: {
        Args: {
          p_designation?: string
          p_exclude_lead_id?: string
          p_phone: string
        }
        Returns: Json
      }
      claim_backup_finalization: {
        Args: {
          p_job_id: string
          p_lease_seconds?: number
          p_lease_token: string
        }
        Returns: {
          already_completed: boolean
          claimed: boolean
          current_status: string
        }[]
      }
      claim_backup_table: {
        Args: { p_job_id: string; p_table_name: string }
        Returns: number
      }
      clear_attendance_retention_data: {
        Args: { p_data_type: string; p_record_ids: string[] }
        Returns: {
          clock_in_photo_url: string
          clock_out_photo_url: string
          record_id: string
        }[]
      }
      crm_object_uploaded_by_me: { Args: { p_path: string }; Returns: boolean }
      fill_lead_site_plus_code_if_empty: {
        Args: { p_lead_id: string; p_plus_code: string }
        Returns: Json
      }
      get_all_staff_roles: {
        Args: Record<PropertyKey, never>
        Returns: {
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }[]
      }
      get_attendance_retention_candidates: {
        Args: { p_staff_id?: string }
        Returns: {
          attendance_date: string
          data_type: string
          photo_file_paths: string[]
          record_id: string
          retention_days: number
          staff_id: string
          staff_name: string
        }[]
      }
      get_attendance_retention_candidates_v2: {
        Args: { p_staff_id?: string }
        Returns: {
          attendance_date: string
          data_type: string
          photo_file_paths: string[]
          record_id: string
          retention_days: number
          staff_id: string
          staff_name: string
        }[]
      }
      get_authenticated_active_actor: {
        Args: Record<PropertyKey, never>
        Returns: {
          email: string
          full_name: string
          role: string
          user_id: string
        }[]
      }
      get_current_user_email: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      get_current_user_full_name: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      get_my_accessible_lead_ids: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      get_user_role: {
        Args: { _user_id: string }
        Returns: Database["public"]["Enums"]["app_role"]
      }
      has_discretionary_lead_manage_right: {
        Args: Record<PropertyKey, never>
        Returns: boolean
      }
      has_lead_task_or_collab_access: {
        Args: { p_lead_id: string }
        Returns: boolean
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      invoke_backup_worker: { Args: { job_id?: string }; Returns: undefined }
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      is_assigned_to_me: {
        Args: { assigned_to_value: string }
        Returns: boolean
      }
      is_lead_owner_or_admin: { Args: { p_lead_id: string }; Returns: boolean }
      is_working_staff_role: { Args: { p_role: string }; Returns: boolean }
      log_cross_owner_lead_activity: {
        Args: {
          p_activity_timestamp?: string
          p_activity_type: string
          p_attachments?: Json
          p_description?: string
          p_lead_id: string
          p_metadata?: Json
          p_request_collab?: boolean
          p_request_message?: string
          p_site_plus_code?: string
          p_title: string
        }
        Returns: Json
      }
      manage_lead_collaborators: {
        Args: {
          p_action: string
          p_lead_ids: string[]
          p_role_tag?: string
          p_user_ids: string[]
        }
        Returns: Json
      }
      notify_task_reassignment_batch: {
        Args: { p_new_assignee_name: string; p_task_ids: string[] }
        Returns: Json
      }
      parse_ist_task_timestamp: {
        Args: { p_due_date: string; p_due_time: string }
        Returns: string
      }
      recalculate_lead_follow_up: {
        Args: { lead_uuid: string }
        Returns: undefined
      }
      request_lead_collaboration: {
        Args: { p_lead_id: string; p_message?: string }
        Returns: Json
      }
      resolve_primary_professional_for_lead: {
        Args: { p_lead_id: string }
        Returns: string
      }
      respond_lead_collaboration_request: {
        Args: { p_decision: string; p_request_id: string }
        Returns: Json
      }
      snooze_task: {
        Args: {
          p_due_date?: string
          p_due_time?: string
          p_hours_added?: number
          p_lead_id?: string
          p_related_entity_id?: string
          p_related_entity_type?: string
          p_snoozed_until: string
          p_task_id: string
          p_task_title?: string
          p_user_id?: string
          p_user_name?: string
        }
        Returns: {
          actual_time_spent_minutes: number | null
          assigned_to: string
          attempt_count: number
          closed_at: string | null
          closed_by: string | null
          completed_at: string | null
          completion_key_points: Json | null
          completion_notes: string | null
          completion_outcome: string | null
          completion_status: string | null
          created_at: string
          created_by: string
          custom_reminder_at: string | null
          deal_ready: boolean
          deal_ready_at: string | null
          deleted_at: string | null
          deleted_by: string | null
          description: string | null
          due_date: string
          due_time: string | null
          id: string
          is_deleted: boolean
          is_recurring: boolean | null
          is_starred: boolean | null
          last_attempt_at: string | null
          lead_id: string | null
          max_attempts: number | null
          next_action_payload: Json | null
          next_action_type: string | null
          original_due_date: string | null
          parent_task_id: string | null
          priority: string
          recurrence_day_of_month: number | null
          recurrence_days_of_week: string[] | null
          recurrence_end_date: string | null
          recurrence_end_type: string | null
          recurrence_frequency: string | null
          recurrence_interval: number | null
          recurrence_month: number | null
          recurrence_occurrences_count: number | null
          recurrence_occurrences_limit: number | null
          recurrence_reset_from_completion: boolean | null
          related_entity_id: string | null
          related_entity_type: string | null
          reminded_at: string | null
          reminder: boolean | null
          reminder_offset_hours: number | null
          reminder_time: string | null
          reschedule_count: number
          reschedule_reason: string | null
          snooze_count: number
          snoozed_until: string | null
          status: string
          status_override: string | null
          status_override_at: string | null
          status_override_by: string | null
          status_override_reason: string | null
          suspended_at: string | null
          suspension_reason: string | null
          title: string
          type: string
          updated_at: string
          updated_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "tasks"
          isOneToOne: true
          isSetofReturn: false
        }
      }
    }
    Enums: {
      app_role:
        | "super_admin"
        | "admin"
        | "manager"
        | "sales_user"
        | "sales_viewer"
        | "field_agent"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: [
        "super_admin",
        "admin",
        "manager",
        "sales_user",
        "sales_viewer",
        "field_agent",
      ],
    },
  },
} as const
