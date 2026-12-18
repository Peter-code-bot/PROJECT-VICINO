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
    PostgrestVersion: "14.4"
  }
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      account_deletion_log: {
        Row: {
          deleted_at: string
          deleted_user_id: string
          expires_at: string
          id: string
          summary: Json | null
        }
        Insert: {
          deleted_at?: string
          deleted_user_id: string
          expires_at?: string
          id?: string
          summary?: Json | null
        }
        Update: {
          deleted_at?: string
          deleted_user_id?: string
          expires_at?: string
          id?: string
          summary?: Json | null
        }
        Relationships: []
      }
      actividad_diaria: {
        Row: {
          dia: string
          primera_vez: string
          user_id: string
        }
        Insert: {
          dia: string
          primera_vez?: string
          user_id: string
        }
        Update: {
          dia?: string
          primera_vez?: string
          user_id?: string
        }
        Relationships: []
      }
      apple_device_registrations: {
        Row: {
          created_at: string
          device_library_identifier: string
          pass_id: string
          push_token: string
        }
        Insert: {
          created_at?: string
          device_library_identifier: string
          pass_id: string
          push_token: string
        }
        Update: {
          created_at?: string
          device_library_identifier?: string
          pass_id?: string
          push_token?: string
        }
        Relationships: [
          {
            foreignKeyName: "apple_device_registrations_pass_id_fkey"
            columns: ["pass_id"]
            isOneToOne: false
            referencedRelation: "wallet_passes"
            referencedColumns: ["id"]
          },
        ]
      }
      appointments: {
        Row: {
          appointment_date: string
          appointment_end: string
          appointment_start: string
          buyer_id: string
          created_at: string | null
          id: string
          notes: string | null
          product_id: string
          reminder_1d_sent: boolean
          reminder_1h_sent: boolean
          seller_id: string
          status: string
        }
        Insert: {
          appointment_date: string
          appointment_end: string
          appointment_start: string
          buyer_id: string
          created_at?: string | null
          id?: string
          notes?: string | null
          product_id: string
          reminder_1d_sent?: boolean
          reminder_1h_sent?: boolean
          seller_id: string
          status?: string
        }
        Update: {
          appointment_date?: string
          appointment_end?: string
          appointment_start?: string
          buyer_id?: string
          created_at?: string | null
          id?: string
          notes?: string | null
          product_id?: string
          reminder_1d_sent?: boolean
          reminder_1h_sent?: boolean
          seller_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "appointments_buyer_id_fkey"
            columns: ["buyer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appointments_seller_id_fkey"
            columns: ["seller_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_log: {
        Row: {
          action: string
          actor_id: string | null
          created_at: string
          id: string
          metadata: Json | null
          target_id: string | null
          target_type: string | null
        }
        Insert: {
          action: string
          actor_id?: string | null
          created_at?: string
          id?: string
          metadata?: Json | null
          target_id?: string | null
          target_type?: string | null
        }
        Update: {
          action?: string
          actor_id?: string | null
          created_at?: string
          id?: string
          metadata?: Json | null
          target_id?: string | null
          target_type?: string | null
        }
        Relationships: []
      }
      bookings: {
        Row: {
          comprador_id: string
          created_at: string | null
          duracion: number | null
          estatus: Database["public"]["Enums"]["booking_status"] | null
          fecha: string
          hora_fin: string | null
          hora_inicio: string
          id: string
          notas: string | null
          servicio_id: string
          updated_at: string | null
          vendedor_id: string
        }
        Insert: {
          comprador_id: string
          created_at?: string | null
          duracion?: number | null
          estatus?: Database["public"]["Enums"]["booking_status"] | null
          fecha: string
          hora_fin?: string | null
          hora_inicio: string
          id?: string
          notas?: string | null
          servicio_id: string
          updated_at?: string | null
          vendedor_id: string
        }
        Update: {
          comprador_id?: string
          created_at?: string | null
          duracion?: number | null
          estatus?: Database["public"]["Enums"]["booking_status"] | null
          fecha?: string
          hora_fin?: string | null
          hora_inicio?: string
          id?: string
          notas?: string | null
          servicio_id?: string
          updated_at?: string | null
          vendedor_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bookings_servicio_id_fkey"
            columns: ["servicio_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
        ]
      }
      canales_whatsapp: {
        Row: {
          conectado_por: string | null
          created_at: string
          estado: string
          id: string
          negocio_id: string
          numero_mostrado: string | null
          phone_number_id: string
          updated_at: string
          waba_id: string
        }
        Insert: {
          conectado_por?: string | null
          created_at?: string
          estado?: string
          id?: string
          negocio_id: string
          numero_mostrado?: string | null
          phone_number_id: string
          updated_at?: string
          waba_id: string
        }
        Update: {
          conectado_por?: string | null
          created_at?: string
          estado?: string
          id?: string
          negocio_id?: string
          numero_mostrado?: string | null
          phone_number_id?: string
          updated_at?: string
          waba_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "canales_whatsapp_conectado_por_fkey"
            columns: ["conectado_por"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "canales_whatsapp_negocio_id_fkey"
            columns: ["negocio_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      categories: {
        Row: {
          activo: boolean | null
          created_at: string | null
          icono: string
          id: string
          nombre: string
          orden: number | null
          parent_id: string | null
          slug: string
        }
        Insert: {
          activo?: boolean | null
          created_at?: string | null
          icono: string
          id?: string
          nombre: string
          orden?: number | null
          parent_id?: string | null
          slug: string
        }
        Update: {
          activo?: boolean | null
          created_at?: string | null
          icono?: string
          id?: string
          nombre?: string
          orden?: number | null
          parent_id?: string | null
          slug?: string
        }
        Relationships: [
          {
            foreignKeyName: "categories_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      chats: {
        Row: {
          comprador_id: string
          created_at: string | null
          deleted_at_comprador: string | null
          deleted_at_vendedor: string | null
          id: string
          no_leidos_comprador: number | null
          no_leidos_vendedor: number | null
          oculto_para_comprador: boolean | null
          oculto_para_vendedor: boolean | null
          producto_revision: number
          ultimo_producto_id: string | null
          updated_at: string | null
          vendedor_id: string
        }
        Insert: {
          comprador_id: string
          created_at?: string | null
          deleted_at_comprador?: string | null
          deleted_at_vendedor?: string | null
          id?: string
          no_leidos_comprador?: number | null
          no_leidos_vendedor?: number | null
          oculto_para_comprador?: boolean | null
          oculto_para_vendedor?: boolean | null
          producto_revision?: number
          ultimo_producto_id?: string | null
          updated_at?: string | null
          vendedor_id: string
        }
        Update: {
          comprador_id?: string
          created_at?: string | null
          deleted_at_comprador?: string | null
          deleted_at_vendedor?: string | null
          id?: string
          no_leidos_comprador?: number | null
          no_leidos_vendedor?: number | null
          oculto_para_comprador?: boolean | null
          oculto_para_vendedor?: boolean | null
          producto_revision?: number
          ultimo_producto_id?: string | null
          updated_at?: string | null
          vendedor_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chats_comprador_id_fkey"
            columns: ["comprador_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chats_ultimo_producto_id_fkey"
            columns: ["ultimo_producto_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chats_vendedor_id_fkey"
            columns: ["vendedor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      clics_enlaces_negocio: {
        Row: {
          canal: string
          con_sesion: boolean
          created_at: string
          id: string
          vendedor_id: string
        }
        Insert: {
          canal: string
          con_sesion?: boolean
          created_at?: string
          id?: string
          vendedor_id: string
        }
        Update: {
          canal?: string
          con_sesion?: boolean
          created_at?: string
          id?: string
          vendedor_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "clics_enlaces_negocio_vendedor_id_fkey"
            columns: ["vendedor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      communities: {
        Row: {
          archived_at: string | null
          categoria_id: string
          celda: string
          centro: unknown
          centro_fundacion: unknown
          created_at: string
          descripcion: string | null
          es_privada: boolean
          foto_path: string | null
          fundador_id: string | null
          id: string
          is_hidden: boolean
          miembros_count: number
          nombre: string
          nombre_norm: string
          organizador_id: string | null
          organizador_verificado_at: string | null
          organizador_verificado_por: string | null
          owner_id: string | null
          publicaciones_count: number
          ultima_publicacion_at: string | null
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          categoria_id?: string
          celda?: string
          centro: unknown
          centro_fundacion?: unknown
          created_at?: string
          descripcion?: string | null
          es_privada?: boolean
          foto_path?: string | null
          fundador_id?: string | null
          id?: string
          is_hidden?: boolean
          miembros_count?: number
          nombre: string
          nombre_norm?: string
          organizador_id?: string | null
          organizador_verificado_at?: string | null
          organizador_verificado_por?: string | null
          owner_id?: string | null
          publicaciones_count?: number
          ultima_publicacion_at?: string | null
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          categoria_id?: string
          celda?: string
          centro?: unknown
          centro_fundacion?: unknown
          created_at?: string
          descripcion?: string | null
          es_privada?: boolean
          foto_path?: string | null
          fundador_id?: string | null
          id?: string
          is_hidden?: boolean
          miembros_count?: number
          nombre?: string
          nombre_norm?: string
          organizador_id?: string | null
          organizador_verificado_at?: string | null
          organizador_verificado_por?: string | null
          owner_id?: string | null
          publicaciones_count?: number
          ultima_publicacion_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "communities_categoria_id_fkey"
            columns: ["categoria_id"]
            isOneToOne: false
            referencedRelation: "community_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "communities_fundador_id_fkey"
            columns: ["fundador_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "communities_organizador_id_fkey"
            columns: ["organizador_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "communities_organizador_verificado_por_fkey"
            columns: ["organizador_verificado_por"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "communities_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      community_categories: {
        Row: {
          activo: boolean
          id: string
          nombre: string
          source_category_id: string | null
        }
        Insert: {
          activo?: boolean
          id: string
          nombre: string
          source_category_id?: string | null
        }
        Update: {
          activo?: boolean
          id?: string
          nombre?: string
          source_category_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "community_categories_source_category_id_fkey"
            columns: ["source_category_id"]
            isOneToOne: true
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
        ]
      }
      community_join_requests: {
        Row: {
          community_id: string
          created_at: string
          id: string
          mensaje: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: string
          user_id: string
        }
        Insert: {
          community_id: string
          created_at?: string
          id?: string
          mensaje?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          user_id: string
        }
        Update: {
          community_id?: string
          created_at?: string
          id?: string
          mensaje?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "community_join_requests_community_id_fkey"
            columns: ["community_id"]
            isOneToOne: false
            referencedRelation: "communities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_join_requests_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_join_requests_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      community_members: {
        Row: {
          community_id: string
          en_directorio: boolean
          joined_at: string
          left_at: string | null
          role: string
          user_id: string
        }
        Insert: {
          community_id: string
          en_directorio?: boolean
          joined_at?: string
          left_at?: string | null
          role?: string
          user_id: string
        }
        Update: {
          community_id?: string
          en_directorio?: boolean
          joined_at?: string
          left_at?: string | null
          role?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "community_members_community_id_fkey"
            columns: ["community_id"]
            isOneToOne: false
            referencedRelation: "communities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_members_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      community_post_likes: {
        Row: {
          created_at: string
          post_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          post_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          post_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "community_post_likes_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "community_posts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_post_likes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      community_post_quota: {
        Row: {
          created_at: string
          id: number
          tipo: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: never
          tipo: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: never
          tipo?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "community_post_quota_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      community_posts: {
        Row: {
          author_id: string
          comentarios_count: number
          community_id: string
          created_at: string
          cuerpo: string
          id: string
          imagenes: string[]
          is_hidden: boolean
          likes_count: number
          parent_post_id: string | null
        }
        Insert: {
          author_id: string
          comentarios_count?: number
          community_id: string
          created_at?: string
          cuerpo: string
          id?: string
          imagenes?: string[]
          is_hidden?: boolean
          likes_count?: number
          parent_post_id?: string | null
        }
        Update: {
          author_id?: string
          comentarios_count?: number
          community_id?: string
          created_at?: string
          cuerpo?: string
          id?: string
          imagenes?: string[]
          is_hidden?: boolean
          likes_count?: number
          parent_post_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "community_posts_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_posts_community_id_fkey"
            columns: ["community_id"]
            isOneToOne: false
            referencedRelation: "communities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_posts_parent_fkey"
            columns: ["parent_post_id", "community_id"]
            isOneToOne: false
            referencedRelation: "community_posts"
            referencedColumns: ["id", "community_id"]
          },
        ]
      }
      conversaciones_whatsapp: {
        Row: {
          canal_id: string
          created_at: string
          id: string
          negocio_id: string
          no_leidos: number
          nombre_perfil: string | null
          ultimo_entrante_at: string | null
          ultimo_mensaje_at: string | null
          ultimo_mensaje_texto: string | null
          updated_at: string
          wa_id: string
        }
        Insert: {
          canal_id: string
          created_at?: string
          id?: string
          negocio_id: string
          no_leidos?: number
          nombre_perfil?: string | null
          ultimo_entrante_at?: string | null
          ultimo_mensaje_at?: string | null
          ultimo_mensaje_texto?: string | null
          updated_at?: string
          wa_id: string
        }
        Update: {
          canal_id?: string
          created_at?: string
          id?: string
          negocio_id?: string
          no_leidos?: number
          nombre_perfil?: string | null
          ultimo_entrante_at?: string | null
          ultimo_mensaje_at?: string | null
          ultimo_mensaje_texto?: string | null
          updated_at?: string
          wa_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversaciones_whatsapp_canal_id_negocio_id_fkey"
            columns: ["canal_id", "negocio_id"]
            isOneToOne: false
            referencedRelation: "canales_whatsapp"
            referencedColumns: ["id", "negocio_id"]
          },
          {
            foreignKeyName: "conversaciones_whatsapp_canal_id_fkey"
            columns: ["canal_id"]
            isOneToOne: false
            referencedRelation: "canales_whatsapp"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "conversaciones_whatsapp_negocio_id_fkey"
            columns: ["negocio_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      coupons: {
        Row: {
          activo: boolean | null
          codigo: string
          created_at: string | null
          fecha_expiracion: string | null
          fecha_inicio: string | null
          id: string
          tipo_descuento: Database["public"]["Enums"]["coupon_type"]
          updated_at: string | null
          usos_actuales: number | null
          usos_maximos: number | null
          valor: number
          vendedor_id: string
        }
        Insert: {
          activo?: boolean | null
          codigo: string
          created_at?: string | null
          fecha_expiracion?: string | null
          fecha_inicio?: string | null
          id?: string
          tipo_descuento: Database["public"]["Enums"]["coupon_type"]
          updated_at?: string | null
          usos_actuales?: number | null
          usos_maximos?: number | null
          valor: number
          vendedor_id: string
        }
        Update: {
          activo?: boolean | null
          codigo?: string
          created_at?: string | null
          fecha_expiracion?: string | null
          fecha_inicio?: string | null
          id?: string
          tipo_descuento?: Database["public"]["Enums"]["coupon_type"]
          updated_at?: string | null
          usos_actuales?: number | null
          usos_maximos?: number | null
          valor?: number
          vendedor_id?: string
        }
        Relationships: []
      }
      critical_reports: {
        Row: {
          authority_notification_reference: string | null
          authority_notified_at: string | null
          created_at: string
          id: string
          notes: string | null
          report_id: string
          updated_at: string
        }
        Insert: {
          authority_notification_reference?: string | null
          authority_notified_at?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          report_id: string
          updated_at?: string
        }
        Update: {
          authority_notification_reference?: string | null
          authority_notified_at?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          report_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "critical_reports_report_id_fkey"
            columns: ["report_id"]
            isOneToOne: true
            referencedRelation: "reports"
            referencedColumns: ["id"]
          },
        ]
      }
      cuentas_internas: {
        Row: {
          marcada_en: string
          motivo: string
          tipo: string
          user_id: string
        }
        Insert: {
          marcada_en?: string
          motivo: string
          tipo: string
          user_id: string
        }
        Update: {
          marcada_en?: string
          motivo?: string
          tipo?: string
          user_id?: string
        }
        Relationships: []
      }
      disputes: {
        Row: {
          admin_id: string | null
          created_at: string | null
          descripcion: string | null
          evidencia: string[] | null
          id: string
          motivo: string
          reported_id: string
          reporter_id: string
          resolucion: string | null
          resolved_at: string | null
          sale_confirmation_id: string
          status: Database["public"]["Enums"]["dispute_status"] | null
          updated_at: string | null
        }
        Insert: {
          admin_id?: string | null
          created_at?: string | null
          descripcion?: string | null
          evidencia?: string[] | null
          id?: string
          motivo: string
          reported_id: string
          reporter_id: string
          resolucion?: string | null
          resolved_at?: string | null
          sale_confirmation_id: string
          status?: Database["public"]["Enums"]["dispute_status"] | null
          updated_at?: string | null
        }
        Update: {
          admin_id?: string | null
          created_at?: string | null
          descripcion?: string | null
          evidencia?: string[] | null
          id?: string
          motivo?: string
          reported_id?: string
          reporter_id?: string
          resolucion?: string | null
          resolved_at?: string | null
          sale_confirmation_id?: string
          status?: Database["public"]["Enums"]["dispute_status"] | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "disputes_admin_id_fkey"
            columns: ["admin_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "disputes_reported_id_fkey"
            columns: ["reported_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "disputes_reporter_id_fkey"
            columns: ["reporter_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "disputes_sale_confirmation_id_fkey"
            columns: ["sale_confirmation_id"]
            isOneToOne: false
            referencedRelation: "sale_confirmations"
            referencedColumns: ["id"]
          },
        ]
      }
      estados_huerfanos_whatsapp: {
        Row: {
          error_codigo: number | null
          error_detalle: string | null
          estado: string
          negocio_id: string
          recibido_at: string
          wamid: string
        }
        Insert: {
          error_codigo?: number | null
          error_detalle?: string | null
          estado: string
          negocio_id: string
          recibido_at?: string
          wamid: string
        }
        Update: {
          error_codigo?: number | null
          error_detalle?: string | null
          estado?: string
          negocio_id?: string
          recibido_at?: string
          wamid?: string
        }
        Relationships: [
          {
            foreignKeyName: "estados_huerfanos_whatsapp_negocio_id_fkey"
            columns: ["negocio_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      eventos_webhook_whatsapp: {
        Row: {
          cuerpo: Json
          huella: string
          id: string
          recibido_at: string
          resultado: Json | null
        }
        Insert: {
          cuerpo: Json
          huella: string
          id?: string
          recibido_at?: string
          resultado?: Json | null
        }
        Update: {
          cuerpo?: Json
          huella?: string
          id?: string
          recibido_at?: string
          resultado?: Json | null
        }
        Relationships: []
      }
      favorites: {
        Row: {
          created_at: string | null
          id: string
          producto_id: string
          usuario_id: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          producto_id: string
          usuario_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          producto_id?: string
          usuario_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "favorites_producto_id_fkey"
            columns: ["producto_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
        ]
      }
      legal_acceptances: {
        Row: {
          aceptado_en: string
          confirmacion_en: string | null
          confirmacion_evidencia: string | null
          confirmacion_origen: string | null
          confirmacion_tipo: string | null
          documento: string
          id: string
          ip: unknown
          modo: string
          user_agent: string | null
          user_id: string
          version: string
        }
        Insert: {
          aceptado_en?: string
          confirmacion_en?: string | null
          confirmacion_evidencia?: string | null
          confirmacion_origen?: string | null
          confirmacion_tipo?: string | null
          documento: string
          id?: string
          ip?: unknown
          modo: string
          user_agent?: string | null
          user_id: string
          version: string
        }
        Update: {
          aceptado_en?: string
          confirmacion_en?: string | null
          confirmacion_evidencia?: string | null
          confirmacion_origen?: string | null
          confirmacion_tipo?: string | null
          documento?: string
          id?: string
          ip?: unknown
          modo?: string
          user_agent?: string | null
          user_id?: string
          version?: string
        }
        Relationships: [
          {
            foreignKeyName: "legal_acceptances_documento_version_fkey"
            columns: ["documento", "version"]
            isOneToOne: false
            referencedRelation: "legal_documents"
            referencedColumns: ["documento", "version"]
          },
          {
            foreignKeyName: "legal_acceptances_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      legal_documents: {
        Row: {
          documento: string
          publicado_en: string
          resumen: string
          sustancial: boolean | null
          version: string
          vigente_desde: string
        }
        Insert: {
          documento: string
          publicado_en?: string
          resumen: string
          sustancial?: boolean | null
          version: string
          vigente_desde: string
        }
        Update: {
          documento?: string
          publicado_en?: string
          resumen?: string
          sustancial?: boolean | null
          version?: string
          vigente_desde?: string
        }
        Relationships: []
      }
      loyalty_events: {
        Row: {
          actor_id: string | null
          created_at: string
          id: string
          membership_id: string
          motivo: string | null
          origen_id: string | null
          origen_tipo: string | null
          program_id: string
          sellos: number
          tipo: string
        }
        Insert: {
          actor_id?: string | null
          created_at?: string
          id?: string
          membership_id: string
          motivo?: string | null
          origen_id?: string | null
          origen_tipo?: string | null
          program_id: string
          sellos: number
          tipo: string
        }
        Update: {
          actor_id?: string | null
          created_at?: string
          id?: string
          membership_id?: string
          motivo?: string | null
          origen_id?: string | null
          origen_tipo?: string | null
          program_id?: string
          sellos?: number
          tipo?: string
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_events_actor_id_fkey"
            columns: ["actor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_events_membership_id_fkey"
            columns: ["membership_id"]
            isOneToOne: false
            referencedRelation: "loyalty_memberships"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_events_program_id_fkey"
            columns: ["program_id"]
            isOneToOne: false
            referencedRelation: "loyalty_programs"
            referencedColumns: ["id"]
          },
        ]
      }
      loyalty_memberships: {
        Row: {
          created_at: string
          customer_profile_id: string
          id: string
          premios_canjeados: number
          program_id: string
          public_id: string
          sellos_disponibles: number
          sellos_totales: number
          status: string
          updated_at: string
          version_aceptada: number
          wallet_version: number
        }
        Insert: {
          created_at?: string
          customer_profile_id: string
          id?: string
          premios_canjeados?: number
          program_id: string
          public_id?: string
          sellos_disponibles?: number
          sellos_totales?: number
          status?: string
          updated_at?: string
          version_aceptada: number
          wallet_version?: number
        }
        Update: {
          created_at?: string
          customer_profile_id?: string
          id?: string
          premios_canjeados?: number
          program_id?: string
          public_id?: string
          sellos_disponibles?: number
          sellos_totales?: number
          status?: string
          updated_at?: string
          version_aceptada?: number
          wallet_version?: number
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_memberships_customer_profile_id_fkey"
            columns: ["customer_profile_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_memberships_program_id_fkey"
            columns: ["program_id"]
            isOneToOne: false
            referencedRelation: "loyalty_programs"
            referencedColumns: ["id"]
          },
        ]
      }
      loyalty_program_versions: {
        Row: {
          condiciones: string | null
          id: string
          meta_sellos: number
          nombre: string
          premio: string
          program_id: string
          publicado_at: string
          version: number
        }
        Insert: {
          condiciones?: string | null
          id?: string
          meta_sellos: number
          nombre: string
          premio: string
          program_id: string
          publicado_at?: string
          version: number
        }
        Update: {
          condiciones?: string | null
          id?: string
          meta_sellos?: number
          nombre?: string
          premio?: string
          program_id?: string
          publicado_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_program_versions_program_id_fkey"
            columns: ["program_id"]
            isOneToOne: false
            referencedRelation: "loyalty_programs"
            referencedColumns: ["id"]
          },
        ]
      }
      loyalty_programs: {
        Row: {
          color: string
          condiciones: string | null
          created_at: string
          id: string
          meta_sellos: number
          nombre: string
          plantilla: string
          premio: string
          publicado_at: string | null
          seller_id: string
          status: string
          updated_at: string
          version_actual: number
        }
        Insert: {
          color?: string
          condiciones?: string | null
          created_at?: string
          id?: string
          meta_sellos?: number
          nombre: string
          plantilla?: string
          premio: string
          publicado_at?: string | null
          seller_id: string
          status?: string
          updated_at?: string
          version_actual?: number
        }
        Update: {
          color?: string
          condiciones?: string | null
          created_at?: string
          id?: string
          meta_sellos?: number
          nombre?: string
          plantilla?: string
          premio?: string
          publicado_at?: string | null
          seller_id?: string
          status?: string
          updated_at?: string
          version_actual?: number
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_programs_seller_id_fkey"
            columns: ["seller_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      loyalty_redemptions: {
        Row: {
          clave_idempotencia: string
          codigo: string
          confirmed_at: string | null
          confirmed_by: string | null
          costo_sellos: number
          created_at: string
          event_id: string | null
          expires_at: string
          id: string
          membership_id: string
          premio: string
          program_id: string
          status: string
          updated_at: string
          version: number
        }
        Insert: {
          clave_idempotencia: string
          codigo: string
          confirmed_at?: string | null
          confirmed_by?: string | null
          costo_sellos: number
          created_at?: string
          event_id?: string | null
          expires_at: string
          id?: string
          membership_id: string
          premio: string
          program_id: string
          status?: string
          updated_at?: string
          version: number
        }
        Update: {
          clave_idempotencia?: string
          codigo?: string
          confirmed_at?: string | null
          confirmed_by?: string | null
          costo_sellos?: number
          created_at?: string
          event_id?: string | null
          expires_at?: string
          id?: string
          membership_id?: string
          premio?: string
          program_id?: string
          status?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_redemptions_confirmed_by_fkey"
            columns: ["confirmed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "loyalty_events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_membership_id_fkey"
            columns: ["membership_id"]
            isOneToOne: false
            referencedRelation: "loyalty_memberships"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "loyalty_redemptions_program_id_fkey"
            columns: ["program_id"]
            isOneToOne: false
            referencedRelation: "loyalty_programs"
            referencedColumns: ["id"]
          },
        ]
      }
      loyalty_sellos_fallidos: {
        Row: {
          buyer_id: string
          created_at: string
          error: string | null
          sale_id: string
          seller_id: string
        }
        Insert: {
          buyer_id: string
          created_at?: string
          error?: string | null
          sale_id: string
          seller_id: string
        }
        Update: {
          buyer_id?: string
          created_at?: string
          error?: string | null
          sale_id?: string
          seller_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "loyalty_sellos_fallidos_sale_id_fkey"
            columns: ["sale_id"]
            isOneToOne: true
            referencedRelation: "sale_confirmations"
            referencedColumns: ["id"]
          },
        ]
      }
      media_assets: {
        Row: {
          created_at: string | null
          duration_sec: number | null
          height: number | null
          id: string
          order_index: number | null
          owner_id: string
          owner_type: string
          size_kb: number | null
          type: string
          updated_at: string | null
          url_optimized: string | null
          url_original: string
          url_thumbnail: string | null
          width: number | null
        }
        Insert: {
          created_at?: string | null
          duration_sec?: number | null
          height?: number | null
          id?: string
          order_index?: number | null
          owner_id: string
          owner_type: string
          size_kb?: number | null
          type: string
          updated_at?: string | null
          url_optimized?: string | null
          url_original: string
          url_thumbnail?: string | null
          width?: number | null
        }
        Update: {
          created_at?: string | null
          duration_sec?: number | null
          height?: number | null
          id?: string
          order_index?: number | null
          owner_id?: string
          owner_type?: string
          size_kb?: number | null
          type?: string
          updated_at?: string | null
          url_optimized?: string | null
          url_original?: string
          url_thumbnail?: string | null
          width?: number | null
        }
        Relationships: []
      }
      media_processing_jobs: {
        Row: {
          attempts: number
          created_at: string
          duration: number | null
          error_code: string | null
          id: string
          idempotency_key: string
          input_deleted_at: string | null
          input_path: string
          input_size: number
          lease_id: string | null
          lease_until: string | null
          mime: string
          output_deleted_at: string | null
          output_path: string
          output_size: number | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          duration?: number | null
          error_code?: string | null
          id?: string
          idempotency_key: string
          input_deleted_at?: string | null
          input_path: string
          input_size: number
          lease_id?: string | null
          lease_until?: string | null
          mime: string
          output_deleted_at?: string | null
          output_path: string
          output_size?: number | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          attempts?: number
          created_at?: string
          duration?: number | null
          error_code?: string | null
          id?: string
          idempotency_key?: string
          input_deleted_at?: string | null
          input_path?: string
          input_size?: number
          lease_id?: string | null
          lease_until?: string | null
          mime?: string
          output_deleted_at?: string | null
          output_path?: string
          output_size?: number | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      mensajes_whatsapp: {
        Row: {
          contexto_wamid: string | null
          conversacion_id: string
          created_at: string
          direccion: string
          enviado_por: string | null
          error_codigo: number | null
          error_detalle: string | null
          estado: string
          id: string
          marca_tiempo: string
          negocio_id: string
          texto: string | null
          tipo: string
          wamid: string | null
        }
        Insert: {
          contexto_wamid?: string | null
          conversacion_id: string
          created_at?: string
          direccion: string
          enviado_por?: string | null
          error_codigo?: number | null
          error_detalle?: string | null
          estado: string
          id?: string
          marca_tiempo: string
          negocio_id: string
          texto?: string | null
          tipo: string
          wamid?: string | null
        }
        Update: {
          contexto_wamid?: string | null
          conversacion_id?: string
          created_at?: string
          direccion?: string
          enviado_por?: string | null
          error_codigo?: number | null
          error_detalle?: string | null
          estado?: string
          id?: string
          marca_tiempo?: string
          negocio_id?: string
          texto?: string | null
          tipo?: string
          wamid?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "mensajes_whatsapp_conversacion_id_negocio_id_fkey"
            columns: ["conversacion_id", "negocio_id"]
            isOneToOne: false
            referencedRelation: "conversaciones_whatsapp"
            referencedColumns: ["id", "negocio_id"]
          },
          {
            foreignKeyName: "mensajes_whatsapp_conversacion_id_fkey"
            columns: ["conversacion_id"]
            isOneToOne: false
            referencedRelation: "conversaciones_whatsapp"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mensajes_whatsapp_enviado_por_fkey"
            columns: ["enviado_por"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "mensajes_whatsapp_negocio_id_fkey"
            columns: ["negocio_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          attachments: Json | null
          autor_id: string
          chat_id: string
          clave_idempotencia: string | null
          created_at: string | null
          es_aviso_automatico: boolean
          id: string
          intent_snapshot: Json | null
          intent_status: string | null
          is_hidden: boolean
          leido_por_comprador: boolean | null
          leido_por_vendedor: boolean | null
          metricas_contexto_id: string | null
          metricas_respuesta_a: string | null
          message_type: string
          publicacion_id: string | null
          sale_confirmation_id: string | null
          texto: string
        }
        Insert: {
          attachments?: Json | null
          autor_id: string
          chat_id: string
          clave_idempotencia?: string | null
          created_at?: string | null
          es_aviso_automatico?: boolean
          id?: string
          intent_snapshot?: Json | null
          intent_status?: string | null
          is_hidden?: boolean
          leido_por_comprador?: boolean | null
          leido_por_vendedor?: boolean | null
          metricas_contexto_id?: string | null
          metricas_respuesta_a?: string | null
          message_type?: string
          publicacion_id?: string | null
          sale_confirmation_id?: string | null
          texto: string
        }
        Update: {
          attachments?: Json | null
          autor_id?: string
          chat_id?: string
          clave_idempotencia?: string | null
          created_at?: string | null
          es_aviso_automatico?: boolean
          id?: string
          intent_snapshot?: Json | null
          intent_status?: string | null
          is_hidden?: boolean
          leido_por_comprador?: boolean | null
          leido_por_vendedor?: boolean | null
          metricas_contexto_id?: string | null
          metricas_respuesta_a?: string | null
          message_type?: string
          publicacion_id?: string | null
          sale_confirmation_id?: string | null
          texto?: string
        }
        Relationships: [
          {
            foreignKeyName: "messages_autor_id_fkey"
            columns: ["autor_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_chat_id_fkey"
            columns: ["chat_id"]
            isOneToOne: false
            referencedRelation: "chats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_publicacion_id_fkey"
            columns: ["publicacion_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "messages_sale_confirmation_id_fkey"
            columns: ["sale_confirmation_id"]
            isOneToOne: false
            referencedRelation: "sale_confirmations"
            referencedColumns: ["id"]
          },
        ]
      }
      notifications: {
        Row: {
          created_at: string | null
          data: Json | null
          id: string
          leida: boolean | null
          mensaje: string
          push_sent: boolean | null
          tipo: string
          titulo: string
          user_id: string
        }
        Insert: {
          created_at?: string | null
          data?: Json | null
          id?: string
          leida?: boolean | null
          mensaje: string
          push_sent?: boolean | null
          tipo: string
          titulo: string
          user_id: string
        }
        Update: {
          created_at?: string | null
          data?: Json | null
          id?: string
          leida?: boolean | null
          mensaje?: string
          push_sent?: boolean | null
          tipo?: string
          titulo?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      onboarding_operation_receipts: {
        Row: {
          created_at: string
          operation_id: string
          payload: Json
          response: Json
          user_id: string
        }
        Insert: {
          created_at?: string
          operation_id: string
          payload: Json
          response: Json
          user_id: string
        }
        Update: {
          created_at?: string
          operation_id?: string
          payload?: Json
          response?: Json
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "onboarding_operation_receipts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      ordenes_pago: {
        Row: {
          actualizada_at: string
          autorizada_at: string | null
          buyer_id: string | null
          capture_before: string | null
          cerrada_at: string | null
          chat_id: string | null
          clase_plazo: string
          cobrada_at: string | null
          comision_vicino: number
          creada_at: string
          cuenta_externa_id: string
          entregar_antes_de: string | null
          estado: string
          id: string
          intentos_pago_fallidos: number
          monto_autorizado: number
          monto_capturado: number
          monto_envio: number
          monto_producto: number
          monto_reembolsado: number
          pagar_antes_de: string
          pago_externo_id: string | null
          proveedor: string
          reclamo_hasta: string | null
          sale_confirmation_id: string | null
          seller_id: string | null
          terminos_version: string
          tipo_entrega: string
          vence_autorizacion_at: string | null
        }
        Insert: {
          [_ in never]: never
        }
        Update: {
          [_ in never]: never
        }
        Relationships: []
      }
      ordenes_reclamos: {
        Row: {
          abierto_at: string
          codigo_en_chat: boolean
          descripcion: string | null
          estado: string
          evidencia: string[]
          id: string
          monto_reembolso: number | null
          motivo: string
          nota_admin: string | null
          orden_id: string
          respondido_at: string | null
          responder_hasta: string | null
          respuesta: string | null
          resuelto_at: string | null
          resuelto_por: string | null
          resultado: string | null
        }
        Insert: {
          [_ in never]: never
        }
        Update: {
          [_ in never]: never
        }
        Relationships: []
      }
      pagos_alertas: {
        Row: {
          atendida_at: string | null
          atendida_por: string | null
          creada_at: string
          cuenta_id: string | null
          detalle: Json
          id: string
          nota: string | null
          orden_id: string | null
          tipo: string
        }
        Insert: {
          [_ in never]: never
        }
        Update: {
          [_ in never]: never
        }
        Relationships: []
      }
      pagos_cuentas_vendedor: {
        Row: {
          actualizada_at: string
          creada_at: string
          cuenta_externa_id: string | null
          estado: string
          habilitado_piloto: boolean
          id: string
          proveedor: string
          puede_cobrar: boolean
          suspendida_motivo: string | null
          user_id: string | null
          ventas_protegidas_ok: number
          vinculaciones: number
        }
        Insert: {
          [_ in never]: never
        }
        Update: {
          [_ in never]: never
        }
        Relationships: []
      }
      product_categories: {
        Row: {
          categoria_id: string
          created_at: string | null
          is_primary: boolean
          product_id: string
        }
        Insert: {
          categoria_id: string
          created_at?: string | null
          is_primary?: boolean
          product_id: string
        }
        Update: {
          categoria_id?: string
          created_at?: string | null
          is_primary?: boolean
          product_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_categories_categoria_id_fkey"
            columns: ["categoria_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "product_categories_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
        ]
      }
      product_variants: {
        Row: {
          alto: number | null
          ancho: number | null
          color: string | null
          created_at: string | null
          id: string
          largo: number | null
          peso: number | null
          precio_override: number | null
          producto_id: string
          sku: string | null
          stock: number | null
          talla: string | null
          updated_at: string | null
        }
        Insert: {
          alto?: number | null
          ancho?: number | null
          color?: string | null
          created_at?: string | null
          id?: string
          largo?: number | null
          peso?: number | null
          precio_override?: number | null
          producto_id: string
          sku?: string | null
          stock?: number | null
          talla?: string | null
          updated_at?: string | null
        }
        Update: {
          alto?: number | null
          ancho?: number | null
          color?: string | null
          created_at?: string | null
          id?: string
          largo?: number | null
          peso?: number | null
          precio_override?: number | null
          producto_id?: string
          sku?: string | null
          stock?: number | null
          talla?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_variants_producto_id_fkey"
            columns: ["producto_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
        ]
      }
      products_services: {
        Row: {
          allow_appointments: boolean | null
          appointment_duration_minutes: number | null
          appointment_end_time: string | null
          appointment_start_time: string | null
          categoria: string
          categoria_id: string | null
          color: string | null
          creador_id: string
          created_at: string | null
          delivery_radius_km: number | null
          descripcion: string
          descripcion_en: string | null
          estado: string | null
          estatus: Database["public"]["Enums"]["listing_status"] | null
          favoritos_count: number | null
          galeria_imagenes: string[] | null
          gallery_layout: string | null
          gallery_sizes: Json | null
          id: string
          imagen_principal: string | null
          is_hidden: boolean
          modo_precio: string
          precio: number | null
          precio_negociable: boolean
          search_vector: unknown
          slug: string | null
          sort_order: number
          tipo: Database["public"]["Enums"]["listing_type"]
          tipo_entrega: string | null
          titulo: string
          titulo_en: string | null
          ubicacion: string | null
          ubicacion_exacta: unknown
          ubicacion_geo: unknown
          ubicacion_mapa: unknown
          ubicacion_precision: string
          ubicacion_publica: unknown
          ubicacion_revision: number
          updated_at: string | null
          ventas_count: number | null
          vistas_count: number | null
        }
        Insert: {
          allow_appointments?: boolean | null
          appointment_duration_minutes?: number | null
          appointment_end_time?: string | null
          appointment_start_time?: string | null
          categoria: string
          categoria_id?: string | null
          color?: string | null
          creador_id: string
          created_at?: string | null
          delivery_radius_km?: number | null
          descripcion: string
          descripcion_en?: string | null
          estado?: string | null
          estatus?: Database["public"]["Enums"]["listing_status"] | null
          favoritos_count?: number | null
          galeria_imagenes?: string[] | null
          gallery_layout?: string | null
          gallery_sizes?: Json | null
          id?: string
          imagen_principal?: string | null
          is_hidden?: boolean
          modo_precio?: string
          precio?: number | null
          precio_negociable?: boolean
          search_vector?: unknown
          slug?: string | null
          sort_order?: number
          tipo?: Database["public"]["Enums"]["listing_type"]
          tipo_entrega?: string | null
          titulo: string
          titulo_en?: string | null
          ubicacion?: string | null
          ubicacion_exacta?: never
          ubicacion_geo?: unknown
          ubicacion_mapa?: never
          ubicacion_precision?: string
          ubicacion_publica?: never
          ubicacion_revision?: number
          updated_at?: string | null
          ventas_count?: number | null
          vistas_count?: number | null
        }
        Update: {
          allow_appointments?: boolean | null
          appointment_duration_minutes?: number | null
          appointment_end_time?: string | null
          appointment_start_time?: string | null
          categoria?: string
          categoria_id?: string | null
          color?: string | null
          creador_id?: string
          created_at?: string | null
          delivery_radius_km?: number | null
          descripcion?: string
          descripcion_en?: string | null
          estado?: string | null
          estatus?: Database["public"]["Enums"]["listing_status"] | null
          favoritos_count?: number | null
          galeria_imagenes?: string[] | null
          gallery_layout?: string | null
          gallery_sizes?: Json | null
          id?: string
          imagen_principal?: string | null
          is_hidden?: boolean
          modo_precio?: string
          precio?: number | null
          precio_negociable?: boolean
          search_vector?: unknown
          slug?: string | null
          sort_order?: number
          tipo?: Database["public"]["Enums"]["listing_type"]
          tipo_entrega?: string | null
          titulo?: string
          titulo_en?: string | null
          ubicacion?: string | null
          ubicacion_exacta?: never
          ubicacion_geo?: unknown
          ubicacion_mapa?: never
          ubicacion_precision?: string
          ubicacion_publica?: never
          ubicacion_revision?: number
          updated_at?: string | null
          ventas_count?: number | null
          vistas_count?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "products_services_categoria_id_fkey"
            columns: ["categoria_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_services_creador_id_fkey"
            columns: ["creador_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          alta_vendedor_paso: string | null
          average_rating: number | null
          average_rating_as_buyer: number | null
          average_rating_as_seller: number | null
          bio: string | null
          categoria_negocio: string | null
          created_at: string | null
          descripcion_negocio: string | null
          display_name: string | null
          email: string
          es_vendedor: boolean | null
          facebook_messenger: boolean
          facebook_ruta: string | null
          fcm_token: string | null
          foto: string | null
          google_maps_url: string | null
          google_resenas_url: string | null
          has_seen_onboarding: boolean
          id: string
          instagram_usuario: string | null
          intereses: string[] | null
          is_hidden: boolean
          is_verified: boolean | null
          last_seen_at: string | null
          linkedin_ruta: string | null
          metodos_pago_aceptados: string | null
          nombre: string
          nombre_negocio: string | null
          notification_preferences: Json
          onboarding_camino: string | null
          onboarding_paso: string | null
          onboarding_revision: number
          pinterest_usuario: string | null
          reviews_count: number | null
          reviews_count_as_buyer: number | null
          reviews_count_as_seller: number | null
          rfc: string | null
          seller_type: string | null
          seller_visibility_confirmed_at: string | null
          seller_visibility_version: string | null
          telefono: string | null
          telegram_usuario: string | null
          threads_usuario: string | null
          tiktok_usuario: string | null
          total_sales: number | null
          trust_level: Database["public"]["Enums"]["trust_level"] | null
          trust_points: number | null
          ubicacion: string | null
          ubicacion_lat: number | null
          ubicacion_lng: number | null
          updated_at: string | null
          user_id: string | null
          username: string
          verified_at: string | null
          whatsapp_numero: string | null
          x_usuario: string | null
          youtube_ruta: string | null
        }
        Insert: {
          alta_vendedor_paso?: string | null
          average_rating?: number | null
          average_rating_as_buyer?: number | null
          average_rating_as_seller?: number | null
          bio?: string | null
          categoria_negocio?: string | null
          created_at?: string | null
          descripcion_negocio?: string | null
          display_name?: string | null
          email: string
          es_vendedor?: boolean | null
          facebook_messenger?: boolean
          facebook_ruta?: string | null
          fcm_token?: string | null
          foto?: string | null
          google_maps_url?: string | null
          google_resenas_url?: string | null
          has_seen_onboarding?: boolean
          id: string
          instagram_usuario?: string | null
          intereses?: string[] | null
          is_hidden?: boolean
          is_verified?: boolean | null
          last_seen_at?: string | null
          linkedin_ruta?: string | null
          metodos_pago_aceptados?: string | null
          nombre?: string
          nombre_negocio?: string | null
          notification_preferences?: Json
          onboarding_camino?: string | null
          onboarding_paso?: string | null
          onboarding_revision?: number
          pinterest_usuario?: string | null
          reviews_count?: number | null
          reviews_count_as_buyer?: number | null
          reviews_count_as_seller?: number | null
          rfc?: string | null
          seller_type?: string | null
          seller_visibility_confirmed_at?: string | null
          seller_visibility_version?: string | null
          telefono?: string | null
          telegram_usuario?: string | null
          threads_usuario?: string | null
          tiktok_usuario?: string | null
          total_sales?: number | null
          trust_level?: Database["public"]["Enums"]["trust_level"] | null
          trust_points?: number | null
          ubicacion?: string | null
          ubicacion_lat?: number | null
          ubicacion_lng?: number | null
          updated_at?: string | null
          user_id?: string | null
          username: string
          verified_at?: string | null
          whatsapp_numero?: string | null
          x_usuario?: string | null
          youtube_ruta?: string | null
        }
        Update: {
          alta_vendedor_paso?: string | null
          average_rating?: number | null
          average_rating_as_buyer?: number | null
          average_rating_as_seller?: number | null
          bio?: string | null
          categoria_negocio?: string | null
          created_at?: string | null
          descripcion_negocio?: string | null
          display_name?: string | null
          email?: string
          es_vendedor?: boolean | null
          facebook_messenger?: boolean
          facebook_ruta?: string | null
          fcm_token?: string | null
          foto?: string | null
          google_maps_url?: string | null
          google_resenas_url?: string | null
          has_seen_onboarding?: boolean
          id?: string
          instagram_usuario?: string | null
          intereses?: string[] | null
          is_hidden?: boolean
          is_verified?: boolean | null
          last_seen_at?: string | null
          linkedin_ruta?: string | null
          metodos_pago_aceptados?: string | null
          nombre?: string
          nombre_negocio?: string | null
          notification_preferences?: Json
          onboarding_camino?: string | null
          onboarding_paso?: string | null
          onboarding_revision?: number
          pinterest_usuario?: string | null
          reviews_count?: number | null
          reviews_count_as_buyer?: number | null
          reviews_count_as_seller?: number | null
          rfc?: string | null
          seller_type?: string | null
          seller_visibility_confirmed_at?: string | null
          seller_visibility_version?: string | null
          telefono?: string | null
          telegram_usuario?: string | null
          threads_usuario?: string | null
          tiktok_usuario?: string | null
          total_sales?: number | null
          trust_level?: Database["public"]["Enums"]["trust_level"] | null
          trust_points?: number | null
          ubicacion?: string | null
          ubicacion_lat?: number | null
          ubicacion_lng?: number | null
          updated_at?: string | null
          user_id?: string | null
          username?: string
          verified_at?: string | null
          whatsapp_numero?: string | null
          x_usuario?: string | null
          youtube_ruta?: string | null
        }
        Relationships: []
      }
      purchase_request_categories: {
        Row: {
          categoria_id: string
          created_at: string | null
          request_id: string
        }
        Insert: {
          categoria_id: string
          created_at?: string | null
          request_id: string
        }
        Update: {
          categoria_id?: string
          created_at?: string | null
          request_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_request_categories_categoria_id_fkey"
            columns: ["categoria_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_request_categories_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "purchase_requests"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_requests: {
        Row: {
          budget_estimated: number | null
          buyer_id: string
          created_at: string | null
          description: string | null
          expires_at: string
          id: string
          image_url: string | null
          status: Database["public"]["Enums"]["request_status"]
          title: string
          ubicacion_geo: unknown
          updated_at: string | null
        }
        Insert: {
          budget_estimated?: number | null
          buyer_id: string
          created_at?: string | null
          description?: string | null
          expires_at: string
          id?: string
          image_url?: string | null
          status?: Database["public"]["Enums"]["request_status"]
          title: string
          ubicacion_geo?: unknown
          updated_at?: string | null
        }
        Update: {
          budget_estimated?: number | null
          buyer_id?: string
          created_at?: string | null
          description?: string | null
          expires_at?: string
          id?: string
          image_url?: string | null
          status?: Database["public"]["Enums"]["request_status"]
          title?: string
          ubicacion_geo?: unknown
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "purchase_requests_buyer_id_fkey"
            columns: ["buyer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      reports: {
        Row: {
          created_at: string
          description: string | null
          id: string
          reason: Database["public"]["Enums"]["report_reason"]
          reporter_id: string
          resolution_notes: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: Database["public"]["Enums"]["report_status"]
          target_id: string
          target_type: Database["public"]["Enums"]["report_target_type"]
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          reason: Database["public"]["Enums"]["report_reason"]
          reporter_id: string
          resolution_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["report_status"]
          target_id: string
          target_type: Database["public"]["Enums"]["report_target_type"]
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          reason?: Database["public"]["Enums"]["report_reason"]
          reporter_id?: string
          resolution_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: Database["public"]["Enums"]["report_status"]
          target_id?: string
          target_type?: Database["public"]["Enums"]["report_target_type"]
          updated_at?: string
        }
        Relationships: []
      }
      request_responses: {
        Row: {
          created_at: string | null
          id: string
          linked_product_id: string | null
          message_offer: string
          price_offer: number | null
          request_id: string
          seller_id: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          linked_product_id?: string | null
          message_offer: string
          price_offer?: number | null
          request_id: string
          seller_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          linked_product_id?: string | null
          message_offer?: string
          price_offer?: number | null
          request_id?: string
          seller_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "request_responses_linked_product_id_fkey"
            columns: ["linked_product_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "request_responses_request_id_fkey"
            columns: ["request_id"]
            isOneToOne: false
            referencedRelation: "purchase_requests"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "request_responses_seller_id_fkey"
            columns: ["seller_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      reviews: {
        Row: {
          anonymized_at: string | null
          comentario: string | null
          created_at: string | null
          fotos: string[] | null
          id: string
          is_hidden: boolean
          motivo_reporte: string | null
          origen: string
          product_id: string | null
          rating: number
          reportada: boolean | null
          respuesta: string | null
          respuesta_fecha: string | null
          review_type: Database["public"]["Enums"]["review_type"]
          reviewed_id: string | null
          reviewer_id: string
          sale_confirmation_id: string | null
          updated_at: string | null
          visible: boolean | null
        }
        Insert: {
          anonymized_at?: string | null
          comentario?: string | null
          created_at?: string | null
          fotos?: string[] | null
          id?: string
          is_hidden?: boolean
          motivo_reporte?: string | null
          origen?: string
          product_id?: string | null
          rating: number
          reportada?: boolean | null
          respuesta?: string | null
          respuesta_fecha?: string | null
          review_type: Database["public"]["Enums"]["review_type"]
          reviewed_id?: string | null
          reviewer_id: string
          sale_confirmation_id?: string | null
          updated_at?: string | null
          visible?: boolean | null
        }
        Update: {
          anonymized_at?: string | null
          comentario?: string | null
          created_at?: string | null
          fotos?: string[] | null
          id?: string
          is_hidden?: boolean
          motivo_reporte?: string | null
          origen?: string
          product_id?: string | null
          rating?: number
          reportada?: boolean | null
          respuesta?: string | null
          respuesta_fecha?: string | null
          review_type?: Database["public"]["Enums"]["review_type"]
          reviewed_id?: string | null
          reviewer_id?: string
          sale_confirmation_id?: string | null
          updated_at?: string | null
          visible?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "reviews_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reviews_reviewed_id_fkey"
            columns: ["reviewed_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reviews_reviewer_id_fkey"
            columns: ["reviewer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reviews_sale_confirmation_id_fkey"
            columns: ["sale_confirmation_id"]
            isOneToOne: false
            referencedRelation: "sale_confirmations"
            referencedColumns: ["id"]
          },
        ]
      }
      sale_confirmations: {
        Row: {
          buyer_confirmed: boolean | null
          buyer_confirmed_at: string | null
          buyer_id: string
          cancel_reason: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          cantidad: number
          chat_id: string | null
          clave_idempotencia: string | null
          completed_at: string | null
          created_at: string | null
          id: string
          initiated_by: string
          metodo_pago: string | null
          modo_cobro: string
          notas: string | null
          precio_acordado: number
          product_id: string
          producto_revision: number | null
          purchase_intent_message_id: string | null
          seller_confirmed: boolean | null
          seller_confirmed_at: string | null
          seller_id: string
          status: Database["public"]["Enums"]["sale_status"]
          terms_snapshot: Json | null
          tipo_entrega: string | null
          updated_at: string | null
        }
        Insert: {
          buyer_confirmed?: boolean | null
          buyer_confirmed_at?: string | null
          buyer_id: string
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cantidad?: number
          chat_id?: string | null
          clave_idempotencia?: string | null
          completed_at?: string | null
          created_at?: string | null
          id?: string
          initiated_by: string
          metodo_pago?: string | null
          modo_cobro?: string
          notas?: string | null
          precio_acordado: number
          product_id: string
          producto_revision?: number | null
          purchase_intent_message_id?: string | null
          seller_confirmed?: boolean | null
          seller_confirmed_at?: string | null
          seller_id: string
          status?: Database["public"]["Enums"]["sale_status"]
          terms_snapshot?: Json | null
          tipo_entrega?: string | null
          updated_at?: string | null
        }
        Update: {
          buyer_confirmed?: boolean | null
          buyer_confirmed_at?: string | null
          buyer_id?: string
          cancel_reason?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cantidad?: number
          chat_id?: string | null
          clave_idempotencia?: string | null
          completed_at?: string | null
          created_at?: string | null
          id?: string
          initiated_by?: string
          metodo_pago?: string | null
          modo_cobro?: string
          notas?: string | null
          precio_acordado?: number
          product_id?: string
          producto_revision?: number | null
          purchase_intent_message_id?: string | null
          seller_confirmed?: boolean | null
          seller_confirmed_at?: string | null
          seller_id?: string
          status?: Database["public"]["Enums"]["sale_status"]
          terms_snapshot?: Json | null
          tipo_entrega?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "fk_sale_chat"
            columns: ["chat_id"]
            isOneToOne: false
            referencedRelation: "chats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_confirmations_buyer_id_fkey"
            columns: ["buyer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_confirmations_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_confirmations_initiated_by_fkey"
            columns: ["initiated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_confirmations_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_confirmations_purchase_intent_message_id_fkey"
            columns: ["purchase_intent_message_id"]
            isOneToOne: false
            referencedRelation: "messages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sale_confirmations_seller_id_fkey"
            columns: ["seller_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      seller_rankings: {
        Row: {
          category_id: string
          composite_score: number
          computed_at: string
          id: string
          ingresos: number
          is_frozen: boolean
          period: string
          rating_avg: number | null
          response_avg_minutes: number | null
          seller_id: string
          trust_points_snapshot: number
          ventas_count: number
        }
        Insert: {
          category_id: string
          composite_score?: number
          computed_at?: string
          id?: string
          ingresos?: number
          is_frozen?: boolean
          period: string
          rating_avg?: number | null
          response_avg_minutes?: number | null
          seller_id: string
          trust_points_snapshot?: number
          ventas_count?: number
        }
        Update: {
          category_id?: string
          composite_score?: number
          computed_at?: string
          id?: string
          ingresos?: number
          is_frozen?: boolean
          period?: string
          rating_avg?: number | null
          response_avg_minutes?: number | null
          seller_id?: string
          trust_points_snapshot?: number
          ventas_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "seller_rankings_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "seller_rankings_seller_id_fkey"
            columns: ["seller_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      seller_verification: {
        Row: {
          ai_analizado_en: string | null
          ai_analysis_raw: Json | null
          ai_confidence_score: number | null
          ai_vigente: boolean
          created_at: string | null
          document_type: string | null
          id: string
          ine_back_url: string | null
          ine_front_url: string | null
          reviewed_at: string | null
          reviewer_note: string | null
          selfie_url: string | null
          status: Database["public"]["Enums"]["verification_status"] | null
          submitted_at: string | null
          university_name: string | null
          updated_at: string | null
          user_id: string
        }
        Insert: {
          ai_analizado_en?: string | null
          ai_analysis_raw?: Json | null
          ai_confidence_score?: number | null
          ai_vigente?: boolean
          created_at?: string | null
          document_type?: string | null
          id?: string
          ine_back_url?: string | null
          ine_front_url?: string | null
          reviewed_at?: string | null
          reviewer_note?: string | null
          selfie_url?: string | null
          status?: Database["public"]["Enums"]["verification_status"] | null
          submitted_at?: string | null
          university_name?: string | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          ai_analizado_en?: string | null
          ai_analysis_raw?: Json | null
          ai_confidence_score?: number | null
          ai_vigente?: boolean
          created_at?: string | null
          document_type?: string | null
          id?: string
          ine_back_url?: string | null
          ine_front_url?: string | null
          reviewed_at?: string | null
          reviewer_note?: string | null
          selfie_url?: string | null
          status?: Database["public"]["Enums"]["verification_status"] | null
          submitted_at?: string | null
          university_name?: string | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "seller_verification_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      service_availability: {
        Row: {
          activo: boolean | null
          created_at: string | null
          cupo: number | null
          dia_semana: number
          duracion: number | null
          hora_fin: string
          hora_inicio: string
          id: string
          servicio_id: string
          updated_at: string | null
        }
        Insert: {
          activo?: boolean | null
          created_at?: string | null
          cupo?: number | null
          dia_semana: number
          duracion?: number | null
          hora_fin: string
          hora_inicio: string
          id?: string
          servicio_id: string
          updated_at?: string | null
        }
        Update: {
          activo?: boolean | null
          created_at?: string | null
          cupo?: number | null
          dia_semana?: number
          duracion?: number | null
          hora_fin?: string
          hora_inicio?: string
          id?: string
          servicio_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "service_availability_servicio_id_fkey"
            columns: ["servicio_id"]
            isOneToOne: false
            referencedRelation: "products_services"
            referencedColumns: ["id"]
          },
        ]
      }
      spatial_ref_sys: {
        Row: {
          auth_name: string | null
          auth_srid: number | null
          proj4text: string | null
          srid: number
          srtext: string | null
        }
        Insert: {
          auth_name?: string | null
          auth_srid?: number | null
          proj4text?: string | null
          srid: number
          srtext?: string | null
        }
        Update: {
          auth_name?: string | null
          auth_srid?: number | null
          proj4text?: string | null
          srid?: number
          srtext?: string | null
        }
        Relationships: []
      }
      storage_cleanup_pending: {
        Row: {
          bucket: string
          created_at: string
          former_user_id: string | null
          id: string
          motivo: string | null
          path: string
          resolved_at: string | null
        }
        Insert: {
          bucket: string
          created_at?: string
          former_user_id?: string | null
          id?: string
          motivo?: string | null
          path: string
          resolved_at?: string | null
        }
        Update: {
          bucket?: string
          created_at?: string
          former_user_id?: string | null
          id?: string
          motivo?: string | null
          path?: string
          resolved_at?: string | null
        }
        Relationships: []
      }
      store_follows: {
        Row: {
          created_at: string | null
          follower_id: string
          id: string
          store_id: string
        }
        Insert: {
          created_at?: string | null
          follower_id: string
          id?: string
          store_id: string
        }
        Update: {
          created_at?: string | null
          follower_id?: string
          id?: string
          store_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "store_follows_store_id_fkey"
            columns: ["store_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      trust_level_verification: {
        Row: {
          address_proof_url: string | null
          address_verified: boolean | null
          created_at: string | null
          current_level: Database["public"]["Enums"]["trust_level"] | null
          id: string
          id_back_url: string | null
          id_front_url: string | null
          id_verified: boolean | null
          level_1_completed_at: string | null
          level_2_completed_at: string | null
          phone_number: string | null
          phone_verified: boolean | null
          phone_verified_at: string | null
          reviewer_notes: string | null
          selfie_match_verified: boolean | null
          selfie_url: string | null
          selfie_verified: boolean | null
          updated_at: string | null
          user_id: string
        }
        Insert: {
          address_proof_url?: string | null
          address_verified?: boolean | null
          created_at?: string | null
          current_level?: Database["public"]["Enums"]["trust_level"] | null
          id?: string
          id_back_url?: string | null
          id_front_url?: string | null
          id_verified?: boolean | null
          level_1_completed_at?: string | null
          level_2_completed_at?: string | null
          phone_number?: string | null
          phone_verified?: boolean | null
          phone_verified_at?: string | null
          reviewer_notes?: string | null
          selfie_match_verified?: boolean | null
          selfie_url?: string | null
          selfie_verified?: boolean | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          address_proof_url?: string | null
          address_verified?: boolean | null
          created_at?: string | null
          current_level?: Database["public"]["Enums"]["trust_level"] | null
          id?: string
          id_back_url?: string | null
          id_front_url?: string | null
          id_verified?: boolean | null
          level_1_completed_at?: string | null
          level_2_completed_at?: string | null
          phone_number?: string | null
          phone_verified?: boolean | null
          phone_verified_at?: string | null
          reviewer_notes?: string | null
          selfie_match_verified?: boolean | null
          selfie_url?: string | null
          selfie_verified?: boolean | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      user_blocks: {
        Row: {
          blocked_id: string
          blocker_id: string
          created_at: string
          id: string
        }
        Insert: {
          blocked_id: string
          blocker_id: string
          created_at?: string
          id?: string
        }
        Update: {
          blocked_id?: string
          blocker_id?: string
          created_at?: string
          id?: string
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
      verificacion_ia_consumo: {
        Row: {
          created_at: string
          id: number
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: never
          user_id: string
        }
        Update: {
          created_at?: string
          id?: never
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "verificacion_ia_consumo_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      verification_consent: {
        Row: {
          aceptado_at: string
          aviso_version: string
          id: string
          ip: unknown
          tipo: string
          user_agent: string | null
          user_id: string
        }
        Insert: {
          aceptado_at?: string
          aviso_version: string
          id?: string
          ip?: unknown
          tipo: string
          user_agent?: string | null
          user_id: string
        }
        Update: {
          aceptado_at?: string
          aviso_version?: string
          id?: string
          ip?: unknown
          tipo?: string
          user_agent?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "verification_consent_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      verification_document_purge_log: {
        Row: {
          created_at: string
          deleted_count: number
          deleted_paths: string[]
          error: string | null
          id: number
          phase: string
          run_at: string
          storage_prefix: string
          user_id: string | null
          verification_status: string | null
        }
        Insert: {
          created_at?: string
          deleted_count?: number
          deleted_paths?: string[]
          error?: string | null
          id?: never
          phase: string
          run_at: string
          storage_prefix: string
          user_id?: string | null
          verification_status?: string | null
        }
        Update: {
          created_at?: string
          deleted_count?: number
          deleted_paths?: string[]
          error?: string | null
          id?: never
          phase?: string
          run_at?: string
          storage_prefix?: string
          user_id?: string | null
          verification_status?: string | null
        }
        Relationships: []
      }
      vicino_cobertura: {
        Row: {
          actualizado: string
          centro_lat: number | null
          centro_lng: number | null
          clave: string
          modo: string
          radio_km: number | null
        }
        Insert: {
          actualizado?: string
          centro_lat?: number | null
          centro_lng?: number | null
          clave: string
          modo: string
          radio_km?: number | null
        }
        Update: {
          actualizado?: string
          centro_lat?: number | null
          centro_lng?: number | null
          clave?: string
          modo?: string
          radio_km?: number | null
        }
        Relationships: []
      }
      wallet_passes: {
        Row: {
          authentication_token: string | null
          class_id: string | null
          created_at: string
          emitido_at: string | null
          guardado_at: string | null
          id: string
          membership_id: string
          object_id: string | null
          proveedor: string
          serial_number: string
          ultimo_error: string | null
          ultimo_error_at: string | null
          updated_at: string
          version_deseada: number
          version_sincronizada: number
        }
        Insert: {
          authentication_token?: string | null
          class_id?: string | null
          created_at?: string
          emitido_at?: string | null
          guardado_at?: string | null
          id?: string
          membership_id: string
          object_id?: string | null
          proveedor: string
          serial_number: string
          ultimo_error?: string | null
          ultimo_error_at?: string | null
          updated_at?: string
          version_deseada?: number
          version_sincronizada?: number
        }
        Update: {
          authentication_token?: string | null
          class_id?: string | null
          created_at?: string
          emitido_at?: string | null
          guardado_at?: string | null
          id?: string
          membership_id?: string
          object_id?: string | null
          proveedor?: string
          serial_number?: string
          ultimo_error?: string | null
          ultimo_error_at?: string | null
          updated_at?: string
          version_deseada?: number
          version_sincronizada?: number
        }
        Relationships: [
          {
            foreignKeyName: "wallet_passes_membership_id_fkey"
            columns: ["membership_id"]
            isOneToOne: false
            referencedRelation: "loyalty_memberships"
            referencedColumns: ["id"]
          },
        ]
      }
      wallet_update_jobs: {
        Row: {
          created_at: string
          id: number
          intentos: number
          membership_id: string
          siguiente_intento_at: string
          status: string
          ultimo_error: string | null
          updated_at: string
          version: number
        }
        Insert: {
          created_at?: string
          id?: never
          intentos?: number
          membership_id: string
          siguiente_intento_at?: string
          status?: string
          ultimo_error?: string | null
          updated_at?: string
          version: number
        }
        Update: {
          created_at?: string
          id?: never
          intentos?: number
          membership_id?: string
          siguiente_intento_at?: string
          status?: string
          ultimo_error?: string | null
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "wallet_update_jobs_membership_id_fkey"
            columns: ["membership_id"]
            isOneToOne: false
            referencedRelation: "loyalty_memberships"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      geography_columns: {
        Row: {
          coord_dimension: number | null
          f_geography_column: unknown
          f_table_catalog: unknown
          f_table_name: unknown
          f_table_schema: unknown
          srid: number | null
          type: string | null
        }
        Relationships: []
      }
      geometry_columns: {
        Row: {
          coord_dimension: number | null
          f_geometry_column: unknown
          f_table_catalog: string | null
          f_table_name: unknown
          f_table_schema: unknown
          srid: number | null
          type: string | null
        }
        Insert: {
          coord_dimension?: number | null
          f_geometry_column?: unknown
          f_table_catalog?: string | null
          f_table_name?: unknown
          f_table_schema?: unknown
          srid?: number | null
          type?: string | null
        }
        Update: {
          coord_dimension?: number | null
          f_geometry_column?: unknown
          f_table_catalog?: string | null
          f_table_name?: unknown
          f_table_schema?: unknown
          srid?: number | null
          type?: string | null
        }
        Relationships: []
      }
      v_active_reports_count: {
        Row: {
          report_count: number | null
          target_id: string | null
          target_type: Database["public"]["Enums"]["report_target_type"] | null
        }
        Relationships: []
      }
    }
    Functions: {
      abrir_reclamo_orden: {
        Args: {
          p_descripcion: string
          p_evidencia?: string[]
          p_motivo: string
          p_orden_id: string
        }
        Returns: string
      }
      cancelar_orden: {
        Args: {
          p_motivo?: string
          p_orden_id: string
        }
        Returns: Json
      }
      crear_orden_protegida: {
        Args: {
          p_sale_id: string
        }
        Returns: Json
      }
      pagos_atender_alerta: {
        Args: {
          p_actor_id: string
          p_alerta_id: string
          p_nota: string
        }
        Returns: undefined
      }
      pagos_desvincular_cuenta: {
        Args: {
          p_actor_id: string
          p_nota: string
          p_user_id: string
        }
        Returns: undefined
      }
      pagos_habilitar_vendedor_piloto: {
        Args: {
          p_actor_id: string
          p_habilitar: boolean
          p_nota: string
          p_user_id: string
        }
        Returns: Json
      }
      pagos_puede_ofrecer: {
        Args: {
          p_sale_id: string
        }
        Returns: boolean
      }
      pagos_resolver_captura_fallida: {
        Args: {
          p_accion: string
          p_actor_id: string
          p_nota: string
          p_orden_id: string
        }
        Returns: Json
      }
      pagos_resolver_disputa: {
        Args: {
          p_actor_id: string
          p_monto_reembolso?: number
          p_nota: string
          p_orden_id: string
          p_resultado: string
        }
        Returns: Json
      }
      resolver_reclamo_orden: {
        Args: {
          p_actor_id: string
          p_monto_reembolso?: number
          p_nota: string
          p_reclamo_id: string
          p_resultado: string
        }
        Returns: Json
      }
      responder_reclamo_orden: {
        Args: {
          p_reclamo_id: string
          p_respuesta: string
        }
        Returns: undefined
      }
      revelar_codigo_entrega: {
        Args: {
          p_orden_id: string
        }
        Returns: Json
      }
      validar_codigo_entrega: {
        Args: {
          p_codigo: string
          p_orden_id: string
        }
        Returns: Json
      }
      aparecer_en_directorio_comunidad: {
        Args: {
          p_aparecer: boolean
          p_community_id: string
        }
        Returns: Json
      }
      comercios_de_comunidad: {
        Args: {
          p_community_id: string
          p_despues_id?: string
          p_despues_nombre?: string
          p_limite?: number
        }
        Returns: {
          categoria_negocio: string
          foto: string
          nombre: string
          nombre_orden: string
          trust_level: string
          user_id: string
        }[]
      }
      estado_directorio_comunidad: {
        Args: {
          p_community_id: string
        }
        Returns: {
          aparezco: boolean
          puedo_aparecer: boolean
          total: number
        }[]
      }
      productos_de_comercios: {
        Args: {
          p_creadores: string[]
          p_por_comercio?: number
        }
        Returns: {
          categoria: string
          categoria_slug: string
          creador_id: string
          id: string
          imagen_principal: string
          modo_precio: string
          precio: number
          slug: string
          titulo: string
        }[]
      }
      alternar_asistencia_evento: {
        Args: {
          p_asistir: boolean
          p_event_id: string
        }
        Returns: Json
      }
      asistentes_de_evento: {
        Args: {
          p_desde?: string
          p_event_id: string
          p_limite?: number
        }
        Returns: {
          created_at: string
          foto: string
          nombre: string
          user_id: string
        }[]
      }
      buscar_comunidades_admin: {
        Args: {
          p_limite?: number
          p_texto?: string
        }
        Returns: {
          archivada: boolean
          dueno_id: string
          dueno_nombre: string
          es_privada: boolean
          id: string
          miembros_count: number
          nombre: string
          oculta: boolean
          verificada: boolean
          verificada_at: string
        }[]
      }
      cancelar_evento_comunidad: {
        Args: {
          p_event_id: string
        }
        Returns: Json
      }
      canjear_invitacion_comunidad: {
        Args: {
          p_token: string
        }
        Returns: Json
      }
      crear_evento_comunidad: {
        Args: {
          p_community_id: string
          p_cupo?: number
          p_descripcion?: string
          p_foto_path?: string
          p_inicia_at: string
          p_lugar_direccion?: string
          p_lugar_lat?: number
          p_lugar_lng?: number
          p_lugar_nombre: string
          p_termina_at?: string
          p_titulo: string
        }
        Returns: Json
      }
      crear_invitacion_comunidad: {
        Args: {
          p_community_id: string
          p_dias?: number
          p_entra_directo?: boolean
          p_max_usos?: number
        }
        Returns: Json
      }
      detalle_evento: {
        Args: {
          p_event_id: string
        }
        Returns: {
          asistentes_count: number
          cancelado_at: string
          community_id: string
          community_nombre: string
          cupo: number
          descripcion: string
          es_privada: boolean
          foto_path: string
          id: string
          inicia_at: string
          lugar_direccion: string
          lugar_lat: number
          lugar_lng: number
          lugar_nombre: string
          post_id: string
          soy_mando: boolean
          soy_miembro: boolean
          termina_at: string
          titulo: string
          yo_asisto: boolean
        }[]
      }
      editar_evento_comunidad: {
        Args: {
          p_cupo?: number
          p_descripcion?: string
          p_event_id: string
          p_foto_path?: string
          p_inicia_at: string
          p_lugar_direccion?: string
          p_lugar_lat?: number
          p_lugar_lng?: number
          p_lugar_nombre: string
          p_termina_at?: string
          p_titulo: string
        }
        Returns: Json
      }
      eventos_de_comunidad: {
        Args: {
          p_community_id: string
          p_limite?: number
          p_pasados?: boolean
        }
        Returns: {
          asistentes_count: number
          cancelado_at: string
          community_id: string
          cupo: number
          descripcion: string
          foto_path: string
          id: string
          inicia_at: string
          lugar_direccion: string
          lugar_lat: number
          lugar_lng: number
          lugar_nombre: string
          post_id: string
          termina_at: string
          titulo: string
          yo_asisto: boolean
        }[]
      }
      eventos_de_publicaciones: {
        Args: {
          p_post_ids: string[]
        }
        Returns: {
          asistentes_count: number
          cancelado_at: string
          community_id: string
          cupo: number
          descripcion: string
          foto_path: string
          id: string
          inicia_at: string
          lugar_direccion: string
          lugar_lat: number
          lugar_lng: number
          lugar_nombre: string
          post_id: string
          termina_at: string
          titulo: string
          yo_asisto: boolean
        }[]
      }
      expulsar_miembro_comunidad: {
        Args: {
          p_community_id: string
          p_user_id: string
          p_vetar?: boolean
        }
        Returns: Json
      }
      fijar_publicacion_comunidad: {
        Args: {
          p_fijar: boolean
          p_post_id: string
        }
        Returns: Json
      }
      identidad_organizador: {
        Args: {
          p_community_id: string
        }
        Returns: {
          foto: string
          nombre: string
          organizador_id: string
          verificado_at: string
        }[]
      }
      invitaciones_de_comunidad: {
        Args: {
          p_community_id: string
        }
        Returns: {
          created_at: string
          entra_directo: boolean
          expira_at: string
          invite_id: string
          max_usos: number
          revocada_at: string
          token: string
          usos: number
        }[]
      }
      numeros_de_mi_comunidad: {
        Args: {
          p_community_id: string
        }
        Returns: {
          altas_30d: number
          altas_7d: number
          altas_por_enlace: number
          eventos_proximos: number
          miembros_activos: number
          ultimos_eventos: Json
        }[]
      }
      preparar_origen_alta: {
        Args: { p_codigo: string }
        Returns: Json
      }
      publicaciones_fijadas_de_comunidad: {
        Args: {
          p_community_id: string
        }
        Returns: {
          author_foto: string
          author_id: string
          author_nombre: string
          author_trust_level: string
          comentarios_count: number
          community_es_privada: boolean
          community_id: string
          community_nombre: string
          created_at: string
          cuerpo: string
          fijada_at: string
          id: string
          imagenes: string[]
          le_di_like: boolean
          likes_count: number
        }[]
      }
      quitar_veto_comunidad: {
        Args: {
          p_community_id: string
          p_user_id: string
        }
        Returns: Json
      }
      registrar_origen_alta: {
        Args: { p_token?: string }
        Returns: Json
      }
      crear_contexto_consulta_metricas: {
        Args: { p_chat_id: string; p_publicacion_id: string }
        Returns: Json
      }
      iniciar_sesion_metricas: {
        Args: { p_sesion_id?: string }
        Returns: Json
      }
      registrar_evento_comportamiento: {
        Args: { p_evento: string; p_publicacion_id: string; p_superficie: string; p_evento_id: string; p_sesion_id: string; p_exposicion_id?: string | null; p_version?: number }
        Returns: Json
      }
      obtener_metricas_vendedor: {
        Args: { p_dias?: number }
        Returns: Json
      }
      obtener_metricas_admin: {
        Args: { p_dias?: number }
        Returns: Json
      }
      obtener_actividad_panel: { Args: { p_fin: string; p_inicio: string }; Returns: Json }
      actualizar_presencia_panel: {
        Args: { p_en_primer_plano: boolean; p_orden: number; p_sesion_id: string }
        Returns: boolean
      }
      obtener_presencia_panel: { Args: never; Returns: Json }
      registrar_presencia_panel: { Args: never; Returns: boolean }
      _postgis_deprecate: {
        Args: { newname: string; oldname: string; version: string }
        Returns: undefined
      }
      _postgis_index_extent: {
        Args: { col: string; tbl: unknown }
        Returns: unknown
      }
      _postgis_pgsql_version: { Args: never; Returns: string }
      _postgis_scripts_pgsql_version: { Args: never; Returns: string }
      _postgis_selectivity: {
        Args: { att_name: string; geom: unknown; mode?: string; tbl: unknown }
        Returns: number
      }
      _postgis_stats: {
        Args: { ""?: string; att_name: string; tbl: unknown }
        Returns: string
      }
      _st_3dintersects: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      _st_contains: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      _st_containsproperly: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      _st_coveredby:
        | { Args: { geog1: unknown; geog2: unknown }; Returns: boolean }
        | { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      _st_covers:
        | { Args: { geog1: unknown; geog2: unknown }; Returns: boolean }
        | { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      _st_crosses: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      _st_dwithin: {
        Args: {
          geog1: unknown
          geog2: unknown
          tolerance: number
          use_spheroid?: boolean
        }
        Returns: boolean
      }
      _st_equals: { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      _st_intersects: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      _st_linecrossingdirection: {
        Args: { line1: unknown; line2: unknown }
        Returns: number
      }
      _st_longestline: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      _st_maxdistance: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      _st_orderingequals: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      _st_overlaps: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      _st_sortablehash: { Args: { geom: unknown }; Returns: number }
      _st_touches: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      _st_voronoi: {
        Args: {
          clip?: unknown
          g1: unknown
          return_polygons?: boolean
          tolerance?: number
        }
        Returns: unknown
      }
      _st_within: { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      acepta_notificacion: {
        Args: { p_tipo: string; p_user_id: string }
        Returns: boolean
      }
      activar_modo_vendedor: {
        Args: {
          p_categoria_negocio?: string
          p_descripcion_negocio?: string
          p_foto?: string
          p_metodos_pago_aceptados?: string
          p_nombre_negocio?: string
          p_seller_type?: string
        }
        Returns: Json
      }
      actualizar_enlaces_negocio: {
        Args: {
          p_google_maps_url?: string
          p_google_resenas_url?: string
          p_instagram_usuario?: string
          p_whatsapp_numero?: string
        }
        Returns: Json
      }
      addauth: { Args: { "": string }; Returns: boolean }
      addgeometrycolumn:
        | {
            Args: {
              catalog_name: string
              column_name: string
              new_dim: number
              new_srid_in: number
              new_type: string
              schema_name: string
              table_name: string
              use_typmod?: boolean
            }
            Returns: string
          }
        | {
            Args: {
              column_name: string
              new_dim: number
              new_srid: number
              new_type: string
              schema_name: string
              table_name: string
              use_typmod?: boolean
            }
            Returns: string
          }
        | {
            Args: {
              column_name: string
              new_dim: number
              new_srid: number
              new_type: string
              table_name: string
              use_typmod?: boolean
            }
            Returns: string
          }
      admin_get_user: {
        Args: { p_user_id: string }
        Returns: {
          alta_vendedor_paso: string | null
          average_rating: number | null
          average_rating_as_buyer: number | null
          average_rating_as_seller: number | null
          bio: string | null
          categoria_negocio: string | null
          created_at: string | null
          descripcion_negocio: string | null
          display_name: string | null
          email: string
          es_vendedor: boolean | null
          facebook_messenger: boolean
          facebook_ruta: string | null
          fcm_token: string | null
          foto: string | null
          google_maps_url: string | null
          google_resenas_url: string | null
          has_seen_onboarding: boolean
          id: string
          instagram_usuario: string | null
          intereses: string[] | null
          is_hidden: boolean
          is_verified: boolean | null
          last_seen_at: string | null
          linkedin_ruta: string | null
          metodos_pago_aceptados: string | null
          nombre: string
          nombre_negocio: string | null
          notification_preferences: Json
          onboarding_camino: string | null
          onboarding_paso: string | null
          onboarding_revision: number
          pinterest_usuario: string | null
          reviews_count: number | null
          reviews_count_as_buyer: number | null
          reviews_count_as_seller: number | null
          rfc: string | null
          seller_type: string | null
          seller_visibility_confirmed_at: string | null
          seller_visibility_version: string | null
          telefono: string | null
          telegram_usuario: string | null
          threads_usuario: string | null
          tiktok_usuario: string | null
          total_sales: number | null
          trust_level: Database["public"]["Enums"]["trust_level"] | null
          trust_points: number | null
          ubicacion: string | null
          ubicacion_lat: number | null
          ubicacion_lng: number | null
          updated_at: string | null
          user_id: string | null
          username: string
          verified_at: string | null
          whatsapp_numero: string | null
          x_usuario: string | null
          youtube_ruta: string | null
        }
        SetofOptions: {
          from: "*"
          to: "profiles"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      admin_list_users: {
        Args: never
        Returns: {
          alta_vendedor_paso: string | null
          average_rating: number | null
          average_rating_as_buyer: number | null
          average_rating_as_seller: number | null
          bio: string | null
          categoria_negocio: string | null
          created_at: string | null
          descripcion_negocio: string | null
          display_name: string | null
          email: string
          es_vendedor: boolean | null
          facebook_messenger: boolean
          facebook_ruta: string | null
          fcm_token: string | null
          foto: string | null
          google_maps_url: string | null
          google_resenas_url: string | null
          has_seen_onboarding: boolean
          id: string
          instagram_usuario: string | null
          intereses: string[] | null
          is_hidden: boolean
          is_verified: boolean | null
          last_seen_at: string | null
          linkedin_ruta: string | null
          metodos_pago_aceptados: string | null
          nombre: string
          nombre_negocio: string | null
          notification_preferences: Json
          onboarding_camino: string | null
          onboarding_paso: string | null
          onboarding_revision: number
          pinterest_usuario: string | null
          reviews_count: number | null
          reviews_count_as_buyer: number | null
          reviews_count_as_seller: number | null
          rfc: string | null
          seller_type: string | null
          seller_visibility_confirmed_at: string | null
          seller_visibility_version: string | null
          telefono: string | null
          telegram_usuario: string | null
          threads_usuario: string | null
          tiktok_usuario: string | null
          total_sales: number | null
          trust_level: Database["public"]["Enums"]["trust_level"] | null
          trust_points: number | null
          ubicacion: string | null
          ubicacion_lat: number | null
          ubicacion_lng: number | null
          updated_at: string | null
          user_id: string | null
          username: string
          verified_at: string | null
          whatsapp_numero: string | null
          x_usuario: string | null
          youtube_ruta: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "profiles"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      admin_set_user_role: {
        Args: {
          p_grant: boolean
          p_role: Database["public"]["Enums"]["app_role"]
          p_user_id: string
        }
        Returns: undefined
      }
      admin_set_user_role_secure: {
        Args: {
          p_actor_id: string
          p_grant: boolean
          p_role: Database["public"]["Enums"]["app_role"]
          p_user_id: string
        }
        Returns: undefined
      }
      alternar_like_publicacion: { Args: { p_post_id: string }; Returns: Json }
      alternar_membresia_comunidad: {
        Args: { p_community_id: string }
        Returns: Json
      }
      approve_verification_atomic: {
        Args: { p_user_id: string; p_verification_id: string }
        Returns: Json
      }
      archivar_comunidad: { Args: { p_community_id: string }; Returns: Json }
      archivos_de_la_cuenta: {
        Args: { p_despues?: string; p_usuario: string }
        Returns: {
          bucket: string
          ruta: string
        }[]
      }
      autor_vetado_para_mi: { Args: { p_autor: string }; Returns: boolean }
      avanzar_alta_vendedor: { Args: { p_paso?: string }; Returns: string }
      avisos_legales_pendientes: {
        Args: never
        Returns: {
          documento: string
          resumen: string
          version: string
          vigente_desde: string
        }[]
      }
      cambiar_estado_canal_whatsapp: {
        Args: { p_activo: boolean; p_canal_id: string }
        Returns: boolean
      }
      cancel_product_video_job: { Args: { p_job_id: string }; Returns: Json }
      cancelar_solicitud_union: {
        Args: { p_request_id: string }
        Returns: Json
      }
      centro_de_mi_comunidad: {
        Args: { p_community_id: string }
        Returns: {
          es_privada: boolean
          lat: number
          lat_fundacion: number
          lng: number
          lng_fundacion: number
          movimientos_restantes_24h: number
          radio_metros: number
        }[]
      }
      cerrar_envio_whatsapp: {
        Args: {
          p_error_codigo?: number
          p_error_detalle?: string
          p_mensaje_id: string
          p_wamid?: string
        }
        Returns: boolean
      }
      chat_attachments_validos: {
        Args: { p_attachments: Json; p_autor_id: string; p_chat_id: string }
        Returns: boolean
      }
      claim_product_video_job: { Args: never; Returns: Json }
      cleanup_old_deletion_logs: { Args: never; Returns: number }
      clics_enlaces_negocio_por_canal: {
        Args: { p_dias?: number }
        Returns: {
          canal: string
          clics: number
        }[]
      }
      comentarios_de_publicacion: {
        Args: {
          cursor_id?: string
          cursor_time?: string
          p_post_id: string
          result_limit?: number
        }
        Returns: {
          author_foto: string
          author_id: string
          author_nombre: string
          created_at: string
          cuerpo: string
          id: string
          imagenes: string[]
          puedo_borrar: boolean
        }[]
      }
      community_post_imagenes_validas: {
        Args: {
          p_author_id: string
          p_community_id: string
          p_imagenes: string[]
        }
        Returns: boolean
      }
      complete_user_onboarding: { Args: never; Returns: undefined }
      comunidad_bloqueo_con_mando: {
        Args: { p_community_id: string; p_user: string }
        Returns: boolean
      }
      comunidad_fundacion_estado: { Args: { p_viewer: string }; Returns: Json }
      comunidad_notifica: {
        Args: {
          p_data: Json
          p_mensaje: string
          p_tipo: string
          p_titulo: string
          p_user_id: string
        }
        Returns: undefined
      }
      comunidad_traspasa_mando: {
        Args: { p_community_id: string; p_saliente: string }
        Returns: undefined
      }
      comunidades_limite: { Args: { p_clave: string }; Returns: number }
      comunidades_publicas_ids: { Args: never; Returns: string[] }
      conectar_canal_whatsapp: {
        Args: {
          p_negocio_id: string
          p_numero_mostrado?: string
          p_phone_number_id: string
          p_waba_id: string
        }
        Returns: string
      }
      confirmar_documentos_cuenta: {
        Args: {
          p_acepta_terminos: boolean
          p_acusa_aviso: boolean
          p_aviso_version: string
          p_terminos_version: string
        }
        Returns: Json
      }
      confirmar_venta: { Args: { p_confirmacion_id: string }; Returns: Json }
      consultar_usuarios_onboarding: {
        Args: { p_sugerencias?: string[]; p_username?: string }
        Returns: Json
      }
      consumir_cuota_verificacion_ia: { Args: never; Returns: Json }
      count_nearby_vendors: {
        Args: { radius_meters?: number; user_lat: number; user_lng: number }
        Returns: number
      }
      create_notification: {
        Args: {
          p_data?: Json
          p_mensaje: string
          p_tipo: string
          p_titulo: string
          p_user_id: string
        }
        Returns: undefined
      }
      create_purchase_request_v2: {
        Args: {
          category_slugs: string[]
          expiry_hours?: number
          operation_id: string
          request_budget?: number
          request_description?: string
          request_image_url?: string
          request_lat: number
          request_lng: number
          request_title: string
        }
        Returns: string
      }
      delete_user_data: { Args: { target_user_id: string }; Returns: Json }
      dentro_de_cobertura: {
        Args: { p_lat: number; p_lng: number }
        Returns: boolean
      }
      descubrir_comunidades: {
        Args: { p_lat: number; p_lng: number; result_limit?: number }
        Returns: {
          categoria_id: string
          descripcion: string
          distancia_m: number
          es_privada: boolean
          foto_path: string
          id: string
          mi_rol: string
          miembros_count: number
          nombre: string
          publicaciones_count: number
          puedo_entrar: boolean
          solicitud_pendiente: boolean
          soy_miembro: boolean
          ultima_publicacion_at: string
        }[]
      }
      detalle_comunidad: {
        Args: { p_community_id: string }
        Returns: {
          archivada: boolean
          categoria_id: string
          created_at: string
          descripcion: string
          disponible: boolean
          es_privada: boolean
          foto_path: string
          id: string
          mi_rol: string
          miembros_count: number
          nombre: string
          publicaciones_count: number
          puedo_entrar: boolean
          solicitud_pendiente: boolean
          soy_fundador: boolean
          soy_miembro: boolean
          ultima_publicacion_at: string
        }[]
      }
      disablelongtransactions: { Args: never; Returns: string }
      dropgeometrycolumn:
        | {
            Args: {
              catalog_name: string
              column_name: string
              schema_name: string
              table_name: string
            }
            Returns: string
          }
        | {
            Args: {
              column_name: string
              schema_name: string
              table_name: string
            }
            Returns: string
          }
        | { Args: { column_name: string; table_name: string }; Returns: string }
      dropgeometrytable:
        | {
            Args: {
              catalog_name: string
              schema_name: string
              table_name: string
            }
            Returns: string
          }
        | { Args: { schema_name: string; table_name: string }; Returns: string }
        | { Args: { table_name: string }; Returns: string }
      editar_centro_comunidad: {
        Args: { p_community_id: string; p_lat: number; p_lng: number }
        Returns: Json
      }
      editar_descripcion_comunidad: {
        Args: { p_community_id: string; p_descripcion?: string }
        Returns: Json
      }
      editar_identidad_comunidad: {
        Args: {
          p_categoria_id: string
          p_community_id: string
          p_foto_path?: string
        }
        Returns: Json
      }
      editar_visibilidad_comunidad: {
        Args: { p_community_id: string; p_privada: boolean }
        Returns: Json
      }
      eliminar_canal_whatsapp: { Args: { p_canal_id: string }; Returns: boolean }
      eliminar_publicacion_comunidad: {
        Args: { p_post_id: string }
        Returns: Json
      }
      enablelongtransactions: { Args: never; Returns: string }
      equals: { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      es_miembro_de_comunidad: {
        Args: { p_community_id: string }
        Returns: boolean
      }
      es_miembro_de_comunidad_por_ruta: {
        Args: { p_ruta: string }
        Returns: boolean
      }
      es_moderador_de_comunidad: {
        Args: { p_community_id: string }
        Returns: boolean
      }
      estado_confirmacion_legal: { Args: never; Returns: Json }
      estado_cuota_fundacion: { Args: never; Returns: Json }
      exigir_confirmacion_legal: { Args: never; Returns: undefined }
      expire_product_video_jobs: { Args: never; Returns: undefined }
      expire_stale_confirmations: { Args: never; Returns: number }
      expire_unlinked_product_video_outputs: {
        Args: { p_public_base_url: string }
        Returns: Json
      }
      feed_comunidades_explorar: {
        Args: {
          cursor_id?: string
          cursor_time?: string
          result_limit?: number
        }
        Returns: {
          author_foto: string
          author_id: string
          author_nombre: string
          author_trust_level: string
          comentarios_count: number
          community_es_privada: boolean
          community_id: string
          community_nombre: string
          created_at: string
          cuerpo: string
          id: string
          imagenes: string[]
          le_di_like: boolean
          likes_count: number
        }[]
      }
      feed_muro_comunidad: {
        Args: {
          cursor_id?: string
          cursor_time?: string
          p_community_id: string
          result_limit?: number
        }
        Returns: {
          author_foto: string
          author_id: string
          author_nombre: string
          author_trust_level: string
          comentarios_count: number
          community_es_privada: boolean
          community_id: string
          community_nombre: string
          created_at: string
          cuerpo: string
          id: string
          imagenes: string[]
          le_di_like: boolean
          likes_count: number
        }[]
      }
      feed_nearby_requests: {
        Args: {
          cat_slug?: string
          cursor_time?: string
          radius_meters?: number
          result_limit?: number
          user_lat: number
          user_lng: number
        }
        Returns: {
          budget_estimated: number
          buyer_id: string
          buyer_profile: Json
          categories: Json
          created_at: string
          description: string
          distance_meters: number
          expires_at: string
          id: string
          image_url: string
          response_count: number
          status: Database["public"]["Enums"]["request_status"]
          title: string
        }[]
      }
      feed_nearby_requests_v2: {
        Args: {
          cat_slug?: string
          cursor_id?: string
          cursor_time?: string
          radius_meters?: number
          result_limit?: number
          user_lat: number
          user_lng: number
        }
        Returns: {
          budget_estimated: number
          buyer_id: string
          buyer_profile: Json
          categories: Json
          created_at: string
          description: string
          distance_meters: number
          expires_at: string
          id: string
          image_url: string
          response_count: number
          status: Database["public"]["Enums"]["request_status"]
          title: string
        }[]
      }
      finalizar_onboarding_v3: {
        Args: {
          p_decision: string
          p_expected_revision: number
          p_operation_id: string
        }
        Returns: Json
      }
      finish_product_video_job: {
        Args: {
          p_duration: number
          p_error_code: string
          p_job_id: string
          p_lease_id: string
          p_output_size: number
          p_status: string
        }
        Returns: boolean
      }
      fundar_comunidad: {
        Args: {
          p_descripcion?: string
          p_lat: number
          p_lng: number
          p_nombre: string
        }
        Returns: Json
      }
      fundar_comunidad_v2: {
        Args: {
          p_categoria_id?: string
          p_creation_id?: string
          p_descripcion?: string
          p_lat: number
          p_lng: number
          p_nombre: string
          p_privada?: boolean
        }
        Returns: Json
      }
      geometry: { Args: { "": string }; Returns: unknown }
      geometry_above: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_below: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_cmp: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      geometry_contained_3d: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_contains: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_contains_3d: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_distance_box: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      geometry_distance_centroid: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      geometry_eq: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_ge: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_gt: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_le: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_left: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_lt: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_overabove: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_overbelow: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_overlaps: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_overlaps_3d: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_overleft: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_overright: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_right: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_same: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_same_3d: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geometry_within: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      geomfromewkt: { Args: { "": string }; Returns: unknown }
      get_available_ranking_periods: {
        Args: never
        Returns: {
          is_frozen: boolean
          period: string
        }[]
      }
      get_booked_slots: {
        Args: { p_date: string; p_product_id: string }
        Returns: {
          appointment_start: string
        }[]
      }
      get_chat_operations: {
        Args: {
          p_chat_id: string
          p_cursor?: Json
          p_ids?: string[]
          p_limit?: number
        }
        Returns: Json
      }
      get_my_profile: {
        Args: never
        Returns: {
          alta_vendedor_paso: string | null
          average_rating: number | null
          average_rating_as_buyer: number | null
          average_rating_as_seller: number | null
          bio: string | null
          categoria_negocio: string | null
          created_at: string | null
          descripcion_negocio: string | null
          display_name: string | null
          email: string
          es_vendedor: boolean | null
          facebook_messenger: boolean
          facebook_ruta: string | null
          fcm_token: string | null
          foto: string | null
          google_maps_url: string | null
          google_resenas_url: string | null
          has_seen_onboarding: boolean
          id: string
          instagram_usuario: string | null
          intereses: string[] | null
          is_hidden: boolean
          is_verified: boolean | null
          last_seen_at: string | null
          linkedin_ruta: string | null
          metodos_pago_aceptados: string | null
          nombre: string
          nombre_negocio: string | null
          notification_preferences: Json
          onboarding_camino: string | null
          onboarding_paso: string | null
          onboarding_revision: number
          pinterest_usuario: string | null
          reviews_count: number | null
          reviews_count_as_buyer: number | null
          reviews_count_as_seller: number | null
          rfc: string | null
          seller_type: string | null
          seller_visibility_confirmed_at: string | null
          seller_visibility_version: string | null
          telefono: string | null
          telegram_usuario: string | null
          threads_usuario: string | null
          tiktok_usuario: string | null
          total_sales: number | null
          trust_level: Database["public"]["Enums"]["trust_level"] | null
          trust_points: number | null
          ubicacion: string | null
          ubicacion_lat: number | null
          ubicacion_lng: number | null
          updated_at: string | null
          user_id: string | null
          username: string
          verified_at: string | null
          whatsapp_numero: string | null
          x_usuario: string | null
          youtube_ruta: string | null
        }
        SetofOptions: {
          from: "*"
          to: "profiles"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      get_or_create_chat: {
        Args: {
          p_comprador_id: string
          p_producto_id?: string
          p_vendedor_id: string
        }
        Returns: string
      }
      get_product_location: {
        Args: { p_product_id: string }
        Returns: {
          lat: number
          lng: number
        }[]
      }
      get_ranking_hiperlocal: {
        Args: {
          p_category_id: string
          p_limit?: number
          p_period: string
          p_radius_meters?: number
          p_user_lat: number
          p_user_lng: number
        }
        Returns: {
          composite_score: number
          display_name: string
          distancia_aprox: number
          foto: string
          is_confiable: boolean
          rank: number
          seller_id: string
          trust_points: number
        }[]
      }
      gettransactionid: { Args: never; Returns: unknown }
      guardar_checkpoint_onboarding_v3: {
        Args: {
          p_camino: string
          p_expected_revision: number
          p_fields?: Json
          p_from_step: string
          p_next_step: string
          p_operation_id: string
        }
        Returns: Json
      }
      guardar_enlaces_negocio: { Args: { p_enlaces: Json }; Returns: Json }
      guardar_paso_onboarding: {
        Args: {
          p_bio?: string
          p_camino?: string
          p_foto?: string
          p_intereses?: string[]
          p_nombre?: string
          p_paso?: string
        }
        Returns: Json
      }
      guardar_paso_onboarding_v2: {
        Args: {
          p_bio?: string
          p_camino?: string
          p_categoria_negocio?: string
          p_descripcion_negocio?: string
          p_foto?: string
          p_intereses?: string[]
          p_metodos_pago_aceptados?: string
          p_nombre?: string
          p_nombre_negocio?: string
          p_paso?: string
          p_seller_type?: string
          p_username?: string
        }
        Returns: Json
      }
      guardar_paso_onboarding_v2_internal: {
        Args: {
          p_bio?: string
          p_camino?: string
          p_categoria_negocio?: string
          p_descripcion_negocio?: string
          p_foto?: string
          p_intereses?: string[]
          p_metodos_pago_aceptados?: string
          p_nombre?: string
          p_nombre_negocio?: string
          p_paso?: string
          p_seller_type?: string
          p_username?: string
        }
        Returns: Json
      }
      guardar_preferencias_notificaciones: {
        Args: { p_preferencias: Json }
        Returns: Json
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      hay_bloqueo_con: { Args: { p_otro: string }; Returns: boolean }
      home_guest_communities_preview: {
        Args: { result_limit?: number }
        Returns: {
          categoria_id: string
          descripcion: string
          foto_path: string
          id: string
          miembros_count: number
          nombre: string
          publicaciones_count: number
          ultima_publicacion_at: string
        }[]
      }
      home_guest_posts_preview: {
        Args: { result_limit?: number }
        Returns: {
          comentarios_count: number
          community_id: string
          community_nombre: string
          contenido: string
          created_at: string
          id: string
          likes_count: number
        }[]
      }
      home_guest_requests_preview: {
        Args: { result_limit?: number }
        Returns: {
          categoria: string
          created_at: string
          descripcion: string
          id: string
          presupuesto_max: number
          titulo: string
        }[]
      }
      increment_product_view: { Args: { p_id: string }; Returns: undefined }
      ingerir_webhook_whatsapp: {
        Args: { p_cuerpo: string; p_firma: string }
        Returns: Json
      }
      iniciar_confirmacion_venta: {
        Args: {
          p_cantidad: number
          p_chat_id: string
          p_clave: string
          p_metodo_pago?: string
          p_notas?: string
          p_precio: number
          p_producto_id: string
          p_revision_esperada: number
          p_tipo_entrega?: string
        }
        Returns: Json
      }
      iniciar_conversacion: {
        Args: {
          p_clave?: string
          p_intencion?: string
          p_producto_id?: string
          p_vendedor_id: string
        }
        Returns: Json
      }
      leer_resenas_local: {
        Args: { p_limit?: number; p_offset?: number; p_reviewed_id: string }
        Returns: Json
      }
      longtransactionsenabled: { Args: never; Returns: boolean }
      loyalty_actor: { Args: never; Returns: string }
      loyalty_aplicar_evento: {
        Args: {
          p_actor: string
          p_membership_id: string
          p_motivo: string
          p_origen_id: string
          p_origen_tipo: string
          p_sellos: number
          p_tipo: string
        }
        Returns: {
          actor_id: string | null
          created_at: string
          id: string
          membership_id: string
          motivo: string | null
          origen_id: string | null
          origen_tipo: string | null
          program_id: string
          sellos: number
          tipo: string
        }
        SetofOptions: {
          from: "*"
          to: "loyalty_events"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      loyalty_canje_cancelar: {
        Args: { p_redemption_id: string }
        Returns: Json
      }
      loyalty_canje_confirmar: { Args: { p_codigo: string }; Returns: Json }
      loyalty_canje_iniciar: {
        Args: { p_clave: string; p_membership_id: string }
        Returns: Json
      }
      loyalty_encolar_wallet: {
        Args: { p_membership_id: string }
        Returns: undefined
      }
      loyalty_inscribirse: { Args: { p_program_id: string }; Returns: Json }
      loyalty_meta_canje: {
        Args: {
          p_membership: Database["public"]["Tables"]["loyalty_memberships"]["Row"]
          p_program: Database["public"]["Tables"]["loyalty_programs"]["Row"]
        }
        Returns: number
      }
      loyalty_mi_tarjeta: { Args: { p_membership_id: string }; Returns: Json }
      loyalty_mis_tarjetas: { Args: never; Returns: Json }
      loyalty_nombre_corto: { Args: { p_nombre: string }; Returns: string }
      loyalty_programa_estado: { Args: { p_estado: string }; Returns: Json }
      loyalty_programa_guardar: {
        Args: {
          p_color?: string
          p_condiciones?: string
          p_meta_sellos: number
          p_nombre: string
          p_plantilla?: string
          p_premio: string
        }
        Returns: Json
      }
      loyalty_registrar_venta_interna: {
        Args: {
          p_actor: string
          p_venta: Database["public"]["Tables"]["sale_confirmations"]["Row"]
        }
        Returns: Json
      }
      loyalty_resumen_negocio: { Args: never; Returns: Json }
      loyalty_revertir_evento: {
        Args: { p_event_id: string; p_motivo?: string }
        Returns: Json
      }
      loyalty_sello_desde_venta: { Args: { p_sale_id: string }; Returns: Json }
      make_admin: { Args: { p_email: string }; Returns: undefined }
      manage_user_role: {
        Args: {
          p_action: string
          p_role: Database["public"]["Enums"]["app_role"]
          p_user_id: string
        }
        Returns: undefined
      }
      marcar_leida_conversacion_whatsapp: {
        Args: { p_conversacion_id: string }
        Returns: string
      }
      marcar_visto: { Args: never; Returns: undefined }
      mark_messages_as_read: {
        Args: { p_chat_id: string; p_user_id: string }
        Returns: undefined
      }
      mark_product_video_input_deleted: {
        Args: { p_job_id: string }
        Returns: boolean
      }
      mark_product_video_output_deleted: {
        Args: { p_job_id: string }
        Returns: boolean
      }
      mark_product_video_uploaded: { Args: { p_job_id: string }; Returns: Json }
      metricas_resumen_externas: {
        Args: never
        Returns: {
          chats_calificados: number
          cuentas_externas: number
          gmv_mxn: number
          miembros_de_comunidades: number
          publicaciones_visibles: number
          solicitudes_abiertas: number
          usuarios_con_visita_30d: number
          usuarios_con_visita_7d: number
          vendedores_con_publicacion: number
          ventas_entre_independientes: number
        }[]
      }
      metricas_semanales_externas: {
        Args: { p_semanas?: number }
        Returns: {
          chats_calificados: number
          chats_iniciados: number
          compradores_activos: number
          cuentas_acumuladas: number
          cuentas_nuevas: number
          gmv_mxn: number
          publicaciones_nuevas: number
          resenas: number
          semana: string
          solicitudes_nuevas: number
          usuarios_activos: number
          usuarios_con_visita: number
          vendedores_activos: number
          vendedores_nuevos: number
          ventas_completadas: number
        }[]
      }
      mis_comunidades: {
        Args: never
        Returns: {
          archivada: boolean
          categoria_id: string
          descripcion: string
          disponible: boolean
          es_privada: boolean
          foto_path: string
          id: string
          mi_rol: string
          miembros_count: number
          nombre: string
          publicaciones_count: number
          puedo_entrar: boolean
          solicitud_pendiente: boolean
          soy_fundador: boolean
          soy_miembro: boolean
          ultima_publicacion_at: string
        }[]
      }
      mis_comunidades_ids: { Args: never; Returns: string[] }
      mis_solicitudes_union: {
        Args: never
        Returns: {
          community_id: string
          community_nombre: string
          created_at: string
          id: string
          mensaje: string
          resolved_at: string
          status: string
        }[]
      }
      moderate_dismiss_reports_for_target_atomic: {
        Args: {
          p_target_id: string
          p_target_type: Database["public"]["Enums"]["report_target_type"]
        }
        Returns: number
      }
      moderate_resolve_report_atomic: {
        Args: {
          p_hide_target?: boolean
          p_notes?: string
          p_report_id: string
          p_status: string
        }
        Returns: undefined
      }
      moderate_review: {
        Args: {
          p_clear_reported?: boolean
          p_review_id: string
          p_visible: boolean
        }
        Returns: undefined
      }
      moderate_set_content_hidden: {
        Args: { p_hidden: boolean; p_target_id: string; p_target_type: string }
        Returns: undefined
      }
      nearby_products: {
        Args: {
          category_filter?: string
          radius_meters?: number
          result_limit?: number
          user_lat: number
          user_lng: number
        }
        Returns: {
          categoria: string
          distance_meters: number
          id: string
          imagen_principal: string
          precio: number
          slug: string
          tipo_entrega: string
          titulo: string
          vendedor_nombre: string
          vendedor_rating: number
          vendedor_reviews: number
          vendedor_trust: string
        }[]
      }
      nearby_request_categories: {
        Args: { radius_meters?: number; user_lat: number; user_lng: number }
        Returns: {
          nombre: string
          slug: string
        }[]
      }
      nombrar_moderador_comunidad: {
        Args: { p_community_id: string; p_user_id: string }
        Returns: Json
      }
      notify_user_as_staff: {
        Args: {
          p_data?: Json
          p_mensaje: string
          p_tipo: string
          p_titulo: string
          p_user_id: string
        }
        Returns: undefined
      }
      obtener_activacion_panel: { Args: never; Returns: Json }
      obtener_estadisticas_categorias: { Args: never; Returns: Json }
      obtener_estadisticas_dominio_panel: { Args: never; Returns: Json }
      obtener_estadisticas_ventas_chat: { Args: never; Returns: Json }
      obtener_interacciones_panel: { Args: never; Returns: Json }
      obtener_interacciones_secciones_panel: { Args: never; Returns: Json }
      obtener_recorrido_compra_panel: { Args: never; Returns: Json }
      obtener_respuesta_consultas_panel: { Args: never; Returns: Json }
      obtener_sesiones_cuenta_panel: { Args: { p_usuario: string }; Returns: Json }
      puede_capturar_interacciones_panel: { Args: never; Returns: boolean }
      onboarding_canonical_snapshot: {
        Args: { p_profile: Database["public"]["Tables"]["profiles"]["Row"] }
        Returns: Json
      }
      populate_geometry_columns:
        | { Args: { tbl_oid: unknown; use_typmod?: boolean }; Returns: number }
        | { Args: { use_typmod?: boolean }; Returns: string }
      postgis_constraint_dims: {
        Args: { geomcolumn: string; geomschema: string; geomtable: string }
        Returns: number
      }
      postgis_constraint_srid: {
        Args: { geomcolumn: string; geomschema: string; geomtable: string }
        Returns: number
      }
      postgis_constraint_type: {
        Args: { geomcolumn: string; geomschema: string; geomtable: string }
        Returns: string
      }
      postgis_extensions_upgrade: { Args: never; Returns: string }
      postgis_full_version: { Args: never; Returns: string }
      postgis_geos_version: { Args: never; Returns: string }
      postgis_lib_build_date: { Args: never; Returns: string }
      postgis_lib_revision: { Args: never; Returns: string }
      postgis_lib_version: { Args: never; Returns: string }
      postgis_libjson_version: { Args: never; Returns: string }
      postgis_liblwgeom_version: { Args: never; Returns: string }
      postgis_libprotobuf_version: { Args: never; Returns: string }
      postgis_libxml_version: { Args: never; Returns: string }
      postgis_proj_version: { Args: never; Returns: string }
      postgis_scripts_build_date: { Args: never; Returns: string }
      postgis_scripts_installed: { Args: never; Returns: string }
      postgis_scripts_released: { Args: never; Returns: string }
      postgis_svn_version: { Args: never; Returns: string }
      postgis_type_name: {
        Args: {
          coord_dimension: number
          geomname: string
          use_new_name?: boolean
        }
        Returns: string
      }
      postgis_version: { Args: never; Returns: string }
      postgis_wagyu_version: { Args: never; Returns: string }
      preparar_envio_whatsapp: {
        Args: { p_conversacion_id: string; p_texto: string }
        Returns: Json
      }
      profile_public_name: {
        Args: {
          p_es_vendedor: boolean
          p_nombre: string
          p_nombre_negocio: string
          p_seller_type: string
        }
        Returns: string
      }
      publicar_en_comunidad: {
        Args: {
          p_community_id: string
          p_imagenes?: string[]
          p_parent_post_id?: string
          p_texto: string
        }
        Returns: Json
      }
      publicar_resena_local: {
        Args: { p_comentario?: string; p_rating: number; p_reviewed_id: string }
        Returns: Json
      }
      puedo_ver_media_de_comunidad: {
        Args: { p_ruta: string }
        Returns: boolean
      }
      puedo_ver_publicacion: { Args: { p_post_id: string }; Returns: boolean }
      purgar_verificacion_ia_consumo: { Args: never; Returns: undefined }
      quitar_moderador_comunidad: {
        Args: { p_community_id: string; p_user_id: string }
        Returns: Json
      }
      recompute_seller_rankings: { Args: { p_period: string }; Returns: number }
      recompute_seller_rankings_for_category: {
        Args: { p_category_id: string; p_period: string }
        Returns: undefined
      }
      registrar_aceptacion_legal: {
        Args: { p_ip?: string; p_modo?: string; p_user_agent?: string }
        Returns: {
          documento: string
          version: string
        }[]
      }
      registrar_chat_compra_panel: {
        Args: { p_chat_id: string; p_clave: string }
        Returns: boolean
      }
      registrar_clic_enlace_negocio: {
        Args: { p_canal: string; p_vendedor_id: string }
        Returns: boolean
      }
      registrar_consentimiento_biometrico: {
        Args: { p_aviso_version: string; p_ip?: string; p_user_agent?: string }
        Returns: string
      }
      registrar_busqueda_categoria_panel: {
        Args: { p_categoria: string; p_sesion_id: string }
        Returns: boolean
      }
      registrar_interaccion_panel: {
        Args: { p_evento: string; p_evento_id: string; p_publicacion_id?: string | null; p_sesion_id: string }
        Returns: boolean
      }
      registrar_toque_compra_panel: {
        Args: { p_clave: string; p_producto_id: string }
        Returns: boolean
      }
      registration_email_exists: { Args: { p_email: string }; Returns: boolean }
      reject_verification_atomic: {
        Args: { p_note: string; p_verification_id: string }
        Returns: Json
      }
      reserve_product_video_job: {
        Args: { p_key: string; p_mime: string; p_size: number }
        Returns: Json
      }
      resolve_dispute_admin: {
        Args: {
          p_decision: Database["public"]["Enums"]["dispute_status"]
          p_dispute_id: string
          p_nota: string
        }
        Returns: string
      }
      resolver_solicitud_union: {
        Args: { p_aceptar: boolean; p_request_id: string }
        Returns: Json
      }
      responder_intencion_compra: {
        Args: {
          p_accion: string
          p_cantidad?: number
          p_message_id: string
          p_notas?: string
          p_precio?: number
        }
        Returns: Json
      }
      revocar_invitacion_comunidad: {
        Args: {
          p_invite_id: string
        }
        Returns: Json
      }
      ruta_de_chat_referenciada: { Args: { p_ruta: string }; Returns: boolean }
      search_map_publications_v1: { Args: { p_query: Json }; Returns: Json }
      search_map_publications_v2: { Args: { p_request: Json }; Returns: Json }
      search_map_publications_v3: { Args: { p_request: Json }; Returns: Json }
      search_map_publications_v4: { Args: { p_request: Json }; Returns: Json }
      search_map_publications_v5: {
        Args: { p_request: Json; p_viewer: string }
        Returns: Json
      }
      search_nearby_products: {
        Args: {
          radius_meters?: number
          search_term?: string
          seller_ids?: string[]
          user_lat: number
          user_lng: number
        }
        Returns: {
          categoria: string
          created_at: string
          id: string
          imagen_principal: string
          precio: number
          precio_negociable: boolean
          product_categories: Json
          profiles: Json
          slug: string
          tipo: string
          titulo: string
          ventas_count: number
        }[]
      }
      search_nearby_products_v4: {
        Args: {
          cursor_id?: string
          cursor_time?: string
          radius_meters?: number
          restrict_seller_mode?: boolean
          result_limit?: number
          search_term?: string
          seller_ids?: string[]
          sin_limite?: boolean
          sort_by_distance?: boolean
          user_lat: number
          user_lng: number
        }
        Returns: {
          categoria: string
          created_at: string
          distance_meters: number
          id: string
          imagen_principal: string
          modo_precio: string
          precio: number
          precio_negociable: boolean
          product_categories: Json
          profiles: Json
          slug: string
          tipo: string
          tipo_entrega: string
          titulo: string
          ventas_count: number
        }[]
      }
      seleccionar_producto_chat: {
        Args: {
          p_chat_id: string
          p_producto_id: string
          p_revision_esperada: number
        }
        Returns: Json
      }
      set_username: { Args: { p_username: string }; Returns: string }
      solicitar_union_comunidad: {
        Args: { p_community_id: string; p_mensaje?: string }
        Returns: Json
      }
      solicitud_aceptada_vigente: {
        Args: { p_community_id: string; p_user: string }
        Returns: boolean
      }
      solicitudes_de_comunidad: {
        Args: {
          cursor_id?: string
          cursor_time?: string
          p_community_id: string
          result_limit?: number
        }
        Returns: {
          created_at: string
          id: string
          mensaje: string
          user_foto: string
          user_id: string
          user_nombre: string
          user_trust_level: string
        }[]
      }
      st_3dclosestpoint: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_3ddistance: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      st_3dintersects: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      st_3dlongestline: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_3dmakebox: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_3dmaxdistance: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      st_3dshortestline: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_addpoint: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_angle:
        | { Args: { line1: unknown; line2: unknown }; Returns: number }
        | {
            Args: { pt1: unknown; pt2: unknown; pt3: unknown; pt4?: unknown }
            Returns: number
          }
      st_area:
        | { Args: { geog: unknown; use_spheroid?: boolean }; Returns: number }
        | { Args: { "": string }; Returns: number }
      st_asencodedpolyline: {
        Args: { geom: unknown; nprecision?: number }
        Returns: string
      }
      st_asewkt: { Args: { "": string }; Returns: string }
      st_asgeojson:
        | {
            Args: { geog: unknown; maxdecimaldigits?: number; options?: number }
            Returns: string
          }
        | {
            Args: { geom: unknown; maxdecimaldigits?: number; options?: number }
            Returns: string
          }
        | {
            Args: {
              geom_column?: string
              maxdecimaldigits?: number
              pretty_bool?: boolean
              r: Record<string, unknown>
            }
            Returns: string
          }
        | { Args: { "": string }; Returns: string }
      st_asgml:
        | {
            Args: {
              geog: unknown
              id?: string
              maxdecimaldigits?: number
              nprefix?: string
              options?: number
            }
            Returns: string
          }
        | {
            Args: { geom: unknown; maxdecimaldigits?: number; options?: number }
            Returns: string
          }
        | { Args: { "": string }; Returns: string }
        | {
            Args: {
              geog: unknown
              id?: string
              maxdecimaldigits?: number
              nprefix?: string
              options?: number
              version: number
            }
            Returns: string
          }
        | {
            Args: {
              geom: unknown
              id?: string
              maxdecimaldigits?: number
              nprefix?: string
              options?: number
              version: number
            }
            Returns: string
          }
      st_askml:
        | {
            Args: { geog: unknown; maxdecimaldigits?: number; nprefix?: string }
            Returns: string
          }
        | {
            Args: { geom: unknown; maxdecimaldigits?: number; nprefix?: string }
            Returns: string
          }
        | { Args: { "": string }; Returns: string }
      st_aslatlontext: {
        Args: { geom: unknown; tmpl?: string }
        Returns: string
      }
      st_asmarc21: { Args: { format?: string; geom: unknown }; Returns: string }
      st_asmvtgeom: {
        Args: {
          bounds: unknown
          buffer?: number
          clip_geom?: boolean
          extent?: number
          geom: unknown
        }
        Returns: unknown
      }
      st_assvg:
        | {
            Args: { geog: unknown; maxdecimaldigits?: number; rel?: number }
            Returns: string
          }
        | {
            Args: { geom: unknown; maxdecimaldigits?: number; rel?: number }
            Returns: string
          }
        | { Args: { "": string }; Returns: string }
      st_astext: { Args: { "": string }; Returns: string }
      st_astwkb:
        | {
            Args: {
              geom: unknown
              prec?: number
              prec_m?: number
              prec_z?: number
              with_boxes?: boolean
              with_sizes?: boolean
            }
            Returns: string
          }
        | {
            Args: {
              geom: unknown[]
              ids: number[]
              prec?: number
              prec_m?: number
              prec_z?: number
              with_boxes?: boolean
              with_sizes?: boolean
            }
            Returns: string
          }
      st_asx3d: {
        Args: { geom: unknown; maxdecimaldigits?: number; options?: number }
        Returns: string
      }
      st_azimuth:
        | { Args: { geog1: unknown; geog2: unknown }; Returns: number }
        | { Args: { geom1: unknown; geom2: unknown }; Returns: number }
      st_boundingdiagonal: {
        Args: { fits?: boolean; geom: unknown }
        Returns: unknown
      }
      st_buffer:
        | {
            Args: { geom: unknown; options?: string; radius: number }
            Returns: unknown
          }
        | {
            Args: { geom: unknown; quadsegs: number; radius: number }
            Returns: unknown
          }
      st_centroid: { Args: { "": string }; Returns: unknown }
      st_clipbybox2d: {
        Args: { box: unknown; geom: unknown }
        Returns: unknown
      }
      st_closestpoint: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_collect: { Args: { geom1: unknown; geom2: unknown }; Returns: unknown }
      st_concavehull: {
        Args: {
          param_allow_holes?: boolean
          param_geom: unknown
          param_pctconvex: number
        }
        Returns: unknown
      }
      st_contains: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      st_containsproperly: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      st_coorddim: { Args: { geometry: unknown }; Returns: number }
      st_coveredby:
        | { Args: { geog1: unknown; geog2: unknown }; Returns: boolean }
        | { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      st_covers:
        | { Args: { geog1: unknown; geog2: unknown }; Returns: boolean }
        | { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      st_crosses: { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      st_curvetoline: {
        Args: { flags?: number; geom: unknown; tol?: number; toltype?: number }
        Returns: unknown
      }
      st_delaunaytriangles: {
        Args: { flags?: number; g1: unknown; tolerance?: number }
        Returns: unknown
      }
      st_difference: {
        Args: { geom1: unknown; geom2: unknown; gridsize?: number }
        Returns: unknown
      }
      st_disjoint: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      st_distance:
        | {
            Args: { geog1: unknown; geog2: unknown; use_spheroid?: boolean }
            Returns: number
          }
        | { Args: { geom1: unknown; geom2: unknown }; Returns: number }
      st_distancesphere:
        | { Args: { geom1: unknown; geom2: unknown }; Returns: number }
        | {
            Args: { geom1: unknown; geom2: unknown; radius: number }
            Returns: number
          }
      st_distancespheroid: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      st_dwithin: {
        Args: {
          geog1: unknown
          geog2: unknown
          tolerance: number
          use_spheroid?: boolean
        }
        Returns: boolean
      }
      st_equals: { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      st_expand:
        | { Args: { box: unknown; dx: number; dy: number }; Returns: unknown }
        | {
            Args: { box: unknown; dx: number; dy: number; dz?: number }
            Returns: unknown
          }
        | {
            Args: {
              dm?: number
              dx: number
              dy: number
              dz?: number
              geom: unknown
            }
            Returns: unknown
          }
      st_force3d: { Args: { geom: unknown; zvalue?: number }; Returns: unknown }
      st_force3dm: {
        Args: { geom: unknown; mvalue?: number }
        Returns: unknown
      }
      st_force3dz: {
        Args: { geom: unknown; zvalue?: number }
        Returns: unknown
      }
      st_force4d: {
        Args: { geom: unknown; mvalue?: number; zvalue?: number }
        Returns: unknown
      }
      st_generatepoints:
        | { Args: { area: unknown; npoints: number }; Returns: unknown }
        | {
            Args: { area: unknown; npoints: number; seed: number }
            Returns: unknown
          }
      st_geogfromtext: { Args: { "": string }; Returns: unknown }
      st_geographyfromtext: { Args: { "": string }; Returns: unknown }
      st_geohash:
        | { Args: { geog: unknown; maxchars?: number }; Returns: string }
        | { Args: { geom: unknown; maxchars?: number }; Returns: string }
      st_geomcollfromtext: { Args: { "": string }; Returns: unknown }
      st_geometricmedian: {
        Args: {
          fail_if_not_converged?: boolean
          g: unknown
          max_iter?: number
          tolerance?: number
        }
        Returns: unknown
      }
      st_geometryfromtext: { Args: { "": string }; Returns: unknown }
      st_geomfromewkt: { Args: { "": string }; Returns: unknown }
      st_geomfromgeojson:
        | { Args: { "": Json }; Returns: unknown }
        | { Args: { "": Json }; Returns: unknown }
        | { Args: { "": string }; Returns: unknown }
      st_geomfromgml: { Args: { "": string }; Returns: unknown }
      st_geomfromkml: { Args: { "": string }; Returns: unknown }
      st_geomfrommarc21: { Args: { marc21xml: string }; Returns: unknown }
      st_geomfromtext: { Args: { "": string }; Returns: unknown }
      st_gmltosql: { Args: { "": string }; Returns: unknown }
      st_hasarc: { Args: { geometry: unknown }; Returns: boolean }
      st_hausdorffdistance: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      st_hexagon: {
        Args: { cell_i: number; cell_j: number; origin?: unknown; size: number }
        Returns: unknown
      }
      st_hexagongrid: {
        Args: { bounds: unknown; size: number }
        Returns: Record<string, unknown>[]
      }
      st_interpolatepoint: {
        Args: { line: unknown; point: unknown }
        Returns: number
      }
      st_intersection: {
        Args: { geom1: unknown; geom2: unknown; gridsize?: number }
        Returns: unknown
      }
      st_intersects:
        | { Args: { geog1: unknown; geog2: unknown }; Returns: boolean }
        | { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      st_isvaliddetail: {
        Args: { flags?: number; geom: unknown }
        Returns: Database["public"]["CompositeTypes"]["valid_detail"]
        SetofOptions: {
          from: "*"
          to: "valid_detail"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      st_length:
        | { Args: { geog: unknown; use_spheroid?: boolean }; Returns: number }
        | { Args: { "": string }; Returns: number }
      st_letters: { Args: { font?: Json; letters: string }; Returns: unknown }
      st_linecrossingdirection: {
        Args: { line1: unknown; line2: unknown }
        Returns: number
      }
      st_linefromencodedpolyline: {
        Args: { nprecision?: number; txtin: string }
        Returns: unknown
      }
      st_linefromtext: { Args: { "": string }; Returns: unknown }
      st_linelocatepoint: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      st_linetocurve: { Args: { geometry: unknown }; Returns: unknown }
      st_locatealong: {
        Args: { geometry: unknown; leftrightoffset?: number; measure: number }
        Returns: unknown
      }
      st_locatebetween: {
        Args: {
          frommeasure: number
          geometry: unknown
          leftrightoffset?: number
          tomeasure: number
        }
        Returns: unknown
      }
      st_locatebetweenelevations: {
        Args: { fromelevation: number; geometry: unknown; toelevation: number }
        Returns: unknown
      }
      st_longestline: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_makebox2d: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_makeline: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_makevalid: {
        Args: { geom: unknown; params: string }
        Returns: unknown
      }
      st_maxdistance: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: number
      }
      st_minimumboundingcircle: {
        Args: { inputgeom: unknown; segs_per_quarter?: number }
        Returns: unknown
      }
      st_mlinefromtext: { Args: { "": string }; Returns: unknown }
      st_mpointfromtext: { Args: { "": string }; Returns: unknown }
      st_mpolyfromtext: { Args: { "": string }; Returns: unknown }
      st_multilinestringfromtext: { Args: { "": string }; Returns: unknown }
      st_multipointfromtext: { Args: { "": string }; Returns: unknown }
      st_multipolygonfromtext: { Args: { "": string }; Returns: unknown }
      st_node: { Args: { g: unknown }; Returns: unknown }
      st_normalize: { Args: { geom: unknown }; Returns: unknown }
      st_offsetcurve: {
        Args: { distance: number; line: unknown; params?: string }
        Returns: unknown
      }
      st_orderingequals: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      st_overlaps: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: boolean
      }
      st_perimeter: {
        Args: { geog: unknown; use_spheroid?: boolean }
        Returns: number
      }
      st_pointfromtext: { Args: { "": string }; Returns: unknown }
      st_pointm: {
        Args: {
          mcoordinate: number
          srid?: number
          xcoordinate: number
          ycoordinate: number
        }
        Returns: unknown
      }
      st_pointz: {
        Args: {
          srid?: number
          xcoordinate: number
          ycoordinate: number
          zcoordinate: number
        }
        Returns: unknown
      }
      st_pointzm: {
        Args: {
          mcoordinate: number
          srid?: number
          xcoordinate: number
          ycoordinate: number
          zcoordinate: number
        }
        Returns: unknown
      }
      st_polyfromtext: { Args: { "": string }; Returns: unknown }
      st_polygonfromtext: { Args: { "": string }; Returns: unknown }
      st_project: {
        Args: { azimuth: number; distance: number; geog: unknown }
        Returns: unknown
      }
      st_quantizecoordinates: {
        Args: {
          g: unknown
          prec_m?: number
          prec_x: number
          prec_y?: number
          prec_z?: number
        }
        Returns: unknown
      }
      st_reduceprecision: {
        Args: { geom: unknown; gridsize: number }
        Returns: unknown
      }
      st_relate: { Args: { geom1: unknown; geom2: unknown }; Returns: string }
      st_removerepeatedpoints: {
        Args: { geom: unknown; tolerance?: number }
        Returns: unknown
      }
      st_segmentize: {
        Args: { geog: unknown; max_segment_length: number }
        Returns: unknown
      }
      st_setsrid:
        | { Args: { geog: unknown; srid: number }; Returns: unknown }
        | { Args: { geom: unknown; srid: number }; Returns: unknown }
      st_sharedpaths: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_shortestline: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_simplifypolygonhull: {
        Args: { geom: unknown; is_outer?: boolean; vertex_fraction: number }
        Returns: unknown
      }
      st_split: { Args: { geom1: unknown; geom2: unknown }; Returns: unknown }
      st_square: {
        Args: { cell_i: number; cell_j: number; origin?: unknown; size: number }
        Returns: unknown
      }
      st_squaregrid: {
        Args: { bounds: unknown; size: number }
        Returns: Record<string, unknown>[]
      }
      st_srid:
        | { Args: { geog: unknown }; Returns: number }
        | { Args: { geom: unknown }; Returns: number }
      st_subdivide: {
        Args: { geom: unknown; gridsize?: number; maxvertices?: number }
        Returns: unknown[]
      }
      st_swapordinates: {
        Args: { geom: unknown; ords: unknown }
        Returns: unknown
      }
      st_symdifference: {
        Args: { geom1: unknown; geom2: unknown; gridsize?: number }
        Returns: unknown
      }
      st_symmetricdifference: {
        Args: { geom1: unknown; geom2: unknown }
        Returns: unknown
      }
      st_tileenvelope: {
        Args: {
          bounds?: unknown
          margin?: number
          x: number
          y: number
          zoom: number
        }
        Returns: unknown
      }
      st_touches: { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      st_transform:
        | {
            Args: { from_proj: string; geom: unknown; to_proj: string }
            Returns: unknown
          }
        | {
            Args: { from_proj: string; geom: unknown; to_srid: number }
            Returns: unknown
          }
        | { Args: { geom: unknown; to_proj: string }; Returns: unknown }
      st_triangulatepolygon: { Args: { g1: unknown }; Returns: unknown }
      st_union:
        | { Args: { geom1: unknown; geom2: unknown }; Returns: unknown }
        | {
            Args: { geom1: unknown; geom2: unknown; gridsize: number }
            Returns: unknown
          }
      st_voronoilines: {
        Args: { extend_to?: unknown; g1: unknown; tolerance?: number }
        Returns: unknown
      }
      st_voronoipolygons: {
        Args: { extend_to?: unknown; g1: unknown; tolerance?: number }
        Returns: unknown
      }
      st_within: { Args: { geom1: unknown; geom2: unknown }; Returns: boolean }
      st_wkbtosql: { Args: { wkb: string }; Returns: unknown }
      st_wkttosql: { Args: { "": string }; Returns: unknown }
      st_wrapx: {
        Args: { geom: unknown; move: number; wrap: number }
        Returns: unknown
      }
      tiene_consentimiento_biometrico: {
        Args: { p_user_id: string }
        Returns: boolean
      }
      ubicacion_de_mi_publicacion: {
        Args: { p_product_id: string }
        Returns: Json
      }
      ubicacion_publica_de_publicacion: {
        Args: { p_decimales?: number; p_product_id: string }
        Returns: Json
      }
      ubicacion_publica_punto: {
        Args: {
          p_decimales: number
          p_exacta: unknown
          p_geo: unknown
          p_precision: string
        }
        Returns: unknown
      }
      unlockrows: { Args: { "": string }; Returns: number }
      update_profile_and_pause_products: {
        Args: {
          p_bio?: string
          p_descripcion_negocio?: string
          p_es_vendedor?: boolean
          p_foto?: string
          p_metodos_pago_aceptados?: string
          p_nombre: string
          p_nombre_negocio?: string
          p_seller_type?: string
          p_ubicacion?: string
          p_user_id: string
        }
        Returns: Json
      }
      update_profile_and_pause_products_internal: {
        Args: {
          p_bio?: string
          p_descripcion_negocio?: string
          p_es_vendedor?: boolean
          p_foto?: string
          p_metodos_pago_aceptados?: string
          p_nombre: string
          p_nombre_negocio?: string
          p_seller_type?: string
          p_ubicacion?: string
          p_user_id: string
        }
        Returns: Json
      }
      updategeometrysrid: {
        Args: {
          catalogn_name: string
          column_name: string
          new_srid_in: number
          schema_name: string
          table_name: string
        }
        Returns: string
      }
      username_validation_status: {
        Args: { p_username: string }
        Returns: string
      }
      verificar_comunidad_organizador: {
        Args: {
          p_community_id: string
          p_verificar: boolean
        }
        Returns: Json
      }
      vetados_de_comunidad: {
        Args: {
          p_community_id: string
        }
        Returns: {
          foto: string
          nombre: string
          user_id: string
          vetado_at: string
        }[]
      }
      vista_invitacion_comunidad: {
        Args: {
          p_token: string
        }
        Returns: {
          categoria_id: string
          es_privada: boolean
          estado: string
          evento_inicia_at: string
          evento_lugar: string
          evento_titulo: string
          foto_path: string
          miembros_count: number
          nombre: string
          organizador_id: string
          organizador_nombre: string
        }[]
      }
      wallet_job_terminar: {
        Args: {
          p_error?: string
          p_id: number
          p_ok: boolean
          p_version_procesada: number
        }
        Returns: undefined
      }
      wallet_jobs_tomar: {
        Args: { p_limite?: number }
        Returns: {
          created_at: string
          id: number
          intentos: number
          membership_id: string
          siguiente_intento_at: string
          status: string
          ultimo_error: string | null
          updated_at: string
          version: number
        }[]
        SetofOptions: {
          from: "*"
          to: "wallet_update_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      wallet_pase_preparar: {
        Args: {
          p_class_id?: string
          p_membership_id: string
          p_object_id?: string
          p_proveedor: string
        }
        Returns: Json
      }
      wallet_snapshot_membresia: {
        Args: { p_membership_id: string }
        Returns: Json
      }
      whatsapp_rango_estado: { Args: { p_estado: string }; Returns: number }
      whatsapp_texto_de_mensaje: { Args: { p_msg: Json }; Returns: string }
    }
    Enums: {
      app_role: "admin" | "moderator" | "user"
      booking_status: "pendiente" | "confirmado" | "completado" | "cancelado"
      coupon_type: "porcentaje" | "monto_fijo"
      dispute_status:
        | "open"
        | "under_review"
        | "resolved_buyer"
        | "resolved_seller"
        | "closed"
      listing_status:
        | "borrador"
        | "disponible"
        | "pausado"
        | "agotado"
        | "eliminado"
      listing_type: "producto" | "servicio"
      report_reason:
        | "spam"
        | "inappropriate_content"
        | "fraud_or_scam"
        | "harassment"
        | "fake_profile"
        | "illegal_product"
        | "copyright_violation"
        | "child_safety"
        | "other"
      report_status: "pending" | "reviewed" | "resolved" | "dismissed"
      report_target_type:
        | "listing"
        | "user"
        | "message"
        | "review"
        | "community_post"
      request_status: "open" | "closed" | "expired"
      review_type: "buyer_to_seller" | "seller_to_buyer"
      sale_status:
        | "pending_confirmation"
        | "completed"
        | "cancelled"
        | "expired"
      trust_level: "nuevo" | "verificado" | "confiable" | "estrella" | "elite"
      verification_status: "pending" | "approved" | "rejected"
    }
    CompositeTypes: {
      geometry_dump: {
        path: number[] | null
        geom: unknown
      }
      valid_detail: {
        valid: boolean | null
        reason: string | null
        location: unknown
      }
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
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      app_role: ["admin", "moderator", "user"],
      booking_status: ["pendiente", "confirmado", "completado", "cancelado"],
      coupon_type: ["porcentaje", "monto_fijo"],
      dispute_status: [
        "open",
        "under_review",
        "resolved_buyer",
        "resolved_seller",
        "closed",
      ],
      listing_status: [
        "borrador",
        "disponible",
        "pausado",
        "agotado",
        "eliminado",
      ],
      listing_type: ["producto", "servicio"],
      report_reason: [
        "spam",
        "inappropriate_content",
        "fraud_or_scam",
        "harassment",
        "fake_profile",
        "illegal_product",
        "copyright_violation",
        "child_safety",
        "other",
      ],
      report_status: ["pending", "reviewed", "resolved", "dismissed"],
      report_target_type: [
        "listing",
        "user",
        "message",
        "review",
        "community_post",
      ],
      request_status: ["open", "closed", "expired"],
      review_type: ["buyer_to_seller", "seller_to_buyer"],
      sale_status: [
        "pending_confirmation",
        "completed",
        "cancelled",
        "expired",
      ],
      trust_level: ["nuevo", "verificado", "confiable", "estrella", "elite"],
      verification_status: ["pending", "approved", "rejected"],
    },
  },
} as const

