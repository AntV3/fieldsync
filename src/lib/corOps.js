// COR (Change Order Request) operations
// Extracted from supabase.js for maintainability
// These methods are spread into the `db` object in supabase.js,
// so all existing `db.createCOR()` etc. calls continue to work unchanged.

import { supabase, isSupabaseConfigured } from './supabaseClient'
import { getClient } from './fieldSession'
import { getSigningClient } from './signingClient'
import { observe } from './observability'
import { resolveClassRate, normalizeJobType } from './laborRateResolver'
import { generateTempId } from './offlineManager'
import { getLocalData, setLocalData } from './localStorageHelpers'
import { sanitize } from './sanitize'

// PostgREST answers PGRST202 (function not in the schema cache) or 42883 when
// an RPC does not exist: the migration that adds it has not been applied.
const featureError = (error) => {
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    const err = new Error('This is not available yet. It needs a database update.')
    err.code = 'FEATURE_NOT_AVAILABLE'
    return err
  }
  return error
}

export const corOps = {
  // Create a new COR (with retry on conflict)
  async createCOR(corData, retryCount = 0) {
    if (isSupabaseConfigured) {
      // Get a fresh COR number if this is a retry
      let corNumber = corData.cor_number
      if (retryCount > 0) {
        corNumber = await this.getNextCORNumber(corData.project_id)
      }

      const { data, error } = await supabase
        .from('change_orders')
        .insert({
          company_id: corData.company_id,
          project_id: corData.project_id,
          area_id: corData.area_id || null,
          cor_number: corNumber,
          title: sanitize.text(corData.title),
          description: sanitize.text(corData.description) || '',
          scope_of_work: sanitize.text(corData.scope_of_work),
          period_start: corData.period_start,
          period_end: corData.period_end,
          status: 'draft',
          // Default markup percentages (basis points)
          labor_markup_percent: corData.labor_markup_percent ?? 1500,
          materials_markup_percent: corData.materials_markup_percent ?? 1500,
          equipment_markup_percent: corData.equipment_markup_percent ?? 1500,
          subcontractors_markup_percent: corData.subcontractors_markup_percent ?? 500,
          // Default fee percentages (basis points)
          liability_insurance_percent: corData.liability_insurance_percent ?? 144,
          bond_percent: corData.bond_percent ?? 100,
          license_fee_percent: corData.license_fee_percent ?? 10,
          created_by: corData.created_by || null
        })
        .select()
        .single()

      // Handle 409 conflict (duplicate COR number) by retrying with fresh number
      // PostgreSQL unique violation = 23505, HTTP conflict = 409
      const isConflict = error?.code === '23505' ||
                         error?.code === 'PGRST116' ||
                         error?.status === 409 ||
                         error?.message?.includes('duplicate') ||
                         error?.message?.includes('unique_cor_number')
      if (isConflict && retryCount < 3) {
        console.warn(`COR number conflict, retrying with fresh number (attempt ${retryCount + 1})`)
        return this.createCOR(corData, retryCount + 1)
      }

      if (error) throw error
      return data
    }
    return null
  },

  // Update COR fields (not line items)
  async updateCOR(corId, updates) {
    if (isSupabaseConfigured) {
      // Allowlist: only permit safe fields to be updated
      const ALLOWED_FIELDS = [
        'title', 'description', 'scope_of_work', 'period_start', 'period_end',
        'area_id', 'group_name',
        'labor_markup_percent', 'materials_markup_percent',
        'equipment_markup_percent', 'subcontractors_markup_percent',
        'liability_insurance_percent', 'bond_percent', 'license_fee_percent',
        'cor_total', 'labor_subtotal', 'materials_subtotal',
        'equipment_subtotal', 'subcontractors_subtotal',
        'labor_markup_amount', 'materials_markup_amount',
        'equipment_markup_amount', 'subcontractors_markup_amount',
        'liability_insurance_amount', 'bond_amount', 'license_fee_amount',
        'additional_fees_total', 'cor_subtotal',
        'notes', 'internal_notes'
      ]
      const filtered = {}
      for (const key of ALLOWED_FIELDS) {
        if (key in updates) filtered[key] = updates[key]
      }

      const { data, error } = await supabase
        .from('change_orders')
        .update({
          ...filtered,
          updated_at: new Date().toISOString()
        })
        .eq('id', corId)
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  // Delete COR (cascade deletes line items and associations)
  async deleteCOR(corId) {
    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('change_orders')
        .delete()
        .eq('id', corId)
      if (error) throw error
    }
  },

  // Bulk update COR group name
  // Requires migration_cor_enhancements.sql to be run for group_name column
  async bulkUpdateCORGroup(corIds, groupName) {
    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('change_orders')
        .update({ group_name: sanitize.text(groupName), updated_at: new Date().toISOString() })
        .in('id', corIds)
      if (error) {
        // Check if the error is due to missing group_name column
        if (error.message?.includes('group_name') || error.code === 'PGRST204') {
          throw new Error('COR grouping requires a database migration. Please run supabase/migrations/20241201000110_cor_enhancements.sql in Supabase SQL Editor.')
        }
        throw error
      }
    }
  },

  // Get all CORs for a project
  async getCORs(projectId, filters = {}) {
    if (isSupabaseConfigured) {
      let query = supabase
        .from('change_orders')
        .select(`
          *,
          areas (id, name),
          labor_count:change_order_labor(count),
          materials_count:change_order_materials(count),
          equipment_count:change_order_equipment(count),
          subcontractors_count:change_order_subcontractors(count),
          tickets_count:change_order_ticket_associations(count)
        `)
        .eq('project_id', projectId)

      // Apply filters
      if (filters.status) {
        query = query.eq('status', filters.status)
      }
      if (filters.area_id) {
        query = query.eq('area_id', filters.area_id)
      }
      if (filters.date_start) {
        query = query.gte('period_start', filters.date_start)
      }
      if (filters.date_end) {
        query = query.lte('period_end', filters.date_end)
      }

      query = query.order('created_at', { ascending: false })

      const { data, error } = await query
      if (error) throw error
      return data
    }
    return []
  },

  // Get single COR with all line items and full backup documentation
  async getCORById(corId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('change_orders')
        .select(`
          *,
          areas (id, name),
          change_order_labor (*),
          change_order_materials (*),
          change_order_equipment (*),
          change_order_subcontractors (*),
          change_order_ticket_associations (
            *,
            t_and_m_tickets (
              *,
              t_and_m_workers (*),
              t_and_m_items (
                *,
                materials_equipment (name, unit, cost_per_unit, category)
              )
            )
          )
        `)
        .eq('id', corId)
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  // Get all CORs for a specific work area
  async getCORsByArea(projectId, areaId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('change_orders')
        .select('*')
        .eq('project_id', projectId)
        .eq('area_id', areaId)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data
    }
    return []
  },

  // Get all CORs available for T&M ticket assignment
  // Used by foremen to assign T&M tickets directly to a COR from the field
  // Only returns CORs that can still receive tickets (not billed or archived)
  async getAssignableCORs(projectId) {
    if (isSupabaseConfigured) {
      const client = getClient()
      if (!client) return []
      const { data, error } = await client
        .from('change_orders')
        .select('id, cor_number, title, status, cor_total')
        .eq('project_id', projectId)
        .in('status', ['draft', 'pending_approval', 'approved'])
        .order('cor_number', { ascending: true })
      if (error) throw error
      return data || []
    }
    return []
  },

  // Get next available COR number for project
  async getNextCORNumber(projectId) {
    if (isSupabaseConfigured) {
      // Get ALL COR numbers for this project to find the highest
      const { data, error } = await supabase
        .from('change_orders')
        .select('cor_number')
        .eq('project_id', projectId)

      if (error) throw error

      if (data && data.length > 0) {
        // Extract all numbers and find the maximum
        let maxNumber = 0
        for (const cor of data) {
          const match = cor.cor_number?.match(/COR #(\d+)/)
          if (match) {
            const num = parseInt(match[1])
            if (num > maxNumber) maxNumber = num
          }
        }
        return `COR #${maxNumber + 1}`
      }
      return 'COR #1'
    }
    return 'COR #1'
  },

  // ============================================
  // COR Line Items - Labor
  // ============================================

  async addCORLaborItem(corId, laborItem) {
    if (isSupabaseConfigured) {
      // Calculate totals
      const regularTotal = Math.round((parseFloat(laborItem.regular_hours) || 0) * (Math.round(Number(laborItem.regular_rate) || 0)))
      const overtimeTotal = Math.round((parseFloat(laborItem.overtime_hours) || 0) * (Math.round(Number(laborItem.overtime_rate) || 0)))
      const total = regularTotal + overtimeTotal

      const { data, error } = await supabase
        .from('change_order_labor')
        .insert({
          change_order_id: corId,
          labor_class: sanitize.text(laborItem.labor_class),
          wage_type: laborItem.wage_type || 'standard',
          regular_hours: laborItem.regular_hours || 0,
          overtime_hours: laborItem.overtime_hours || 0,
          regular_rate: laborItem.regular_rate || 0,
          overtime_rate: laborItem.overtime_rate || 0,
          regular_total: regularTotal,
          overtime_total: overtimeTotal,
          total: total,
          sort_order: laborItem.sort_order || 0,
          source_ticket_id: laborItem.source_ticket_id || null
        })
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  async updateCORLaborItem(itemId, updates) {
    if (isSupabaseConfigured) {
      // Recalculate totals if hours or rates changed
      const updateData = { ...updates }
      if (updates.regular_hours !== undefined || updates.regular_rate !== undefined ||
          updates.overtime_hours !== undefined || updates.overtime_rate !== undefined) {
        // Get current values if not provided
        const { data: current } = await supabase
          .from('change_order_labor')
          .select('regular_hours, overtime_hours, regular_rate, overtime_rate')
          .eq('id', itemId)
          .single()

        const regHours = updates.regular_hours ?? current?.regular_hours ?? 0
        const otHours = updates.overtime_hours ?? current?.overtime_hours ?? 0
        const regRate = updates.regular_rate ?? current?.regular_rate ?? 0
        const otRate = updates.overtime_rate ?? current?.overtime_rate ?? 0

        updateData.regular_total = Math.round(regHours * regRate)
        updateData.overtime_total = Math.round(otHours * otRate)
        updateData.total = updateData.regular_total + updateData.overtime_total
      }

      const { data, error } = await supabase
        .from('change_order_labor')
        .update(updateData)
        .eq('id', itemId)
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  async deleteCORLaborItem(itemId) {
    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('change_order_labor')
        .delete()
        .eq('id', itemId)
      if (error) throw error
    }
  },

  // ============================================
  // COR Line Items - Materials
  // ============================================

  async addCORMaterialItem(corId, materialItem) {
    if (isSupabaseConfigured) {
      const allowedSourceTypes = ['backup_sheet', 'invoice', 'mobilization', 'custom', 'field_ticket', 'rental']
      const sourceType = allowedSourceTypes.includes(materialItem.source_type) ? materialItem.source_type : 'custom'
      const unitCost = Math.round(Number(materialItem.unit_cost) || 0)
      const quantity = Number(materialItem.quantity) || 1
      const total = Math.round(quantity * unitCost)

      const { data, error } = await supabase
        .from('change_order_materials')
        .insert({
          change_order_id: corId,
          description: sanitize.text(materialItem.description) || '',
          quantity: quantity,
          unit: sanitize.text(materialItem.unit) || 'each',
          unit_cost: unitCost,
          total: total,
          source_type: sourceType,
          source_reference: sanitize.text(materialItem.source_reference) || null,
          source_ticket_id: materialItem.source_ticket_id || null,
          sort_order: materialItem.sort_order || 0
        })
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  async updateCORMaterialItem(itemId, updates) {
    if (isSupabaseConfigured) {
      const updateData = { ...updates }
      if (updates.quantity !== undefined || updates.unit_cost !== undefined) {
        const { data: current } = await supabase
          .from('change_order_materials')
          .select('quantity, unit_cost')
          .eq('id', itemId)
          .single()

        const qty = updates.quantity ?? current?.quantity ?? 1
        const cost = updates.unit_cost ?? current?.unit_cost ?? 0
        updateData.total = Math.round(qty * cost)
      }

      const { data, error } = await supabase
        .from('change_order_materials')
        .update(updateData)
        .eq('id', itemId)
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  async deleteCORMaterialItem(itemId) {
    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('change_order_materials')
        .delete()
        .eq('id', itemId)
      if (error) throw error
    }
  },

  // ============================================
  // COR Line Items - Equipment
  // ============================================

  async addCOREquipmentItem(corId, equipmentItem) {
    if (isSupabaseConfigured) {
      const allowedSourceTypes = ['backup_sheet', 'invoice', 'custom', 'field_ticket', 'rental']
      const sourceType = allowedSourceTypes.includes(equipmentItem.source_type) ? equipmentItem.source_type : 'custom'
      const unitCost = Math.round(Number(equipmentItem.unit_cost) || 0)
      const quantity = Number(equipmentItem.quantity) || 1
      const total = Math.round(quantity * unitCost)

      const { data, error } = await supabase
        .from('change_order_equipment')
        .insert({
          change_order_id: corId,
          description: sanitize.text(equipmentItem.description) || '',
          quantity: quantity,
          unit: sanitize.text(equipmentItem.unit) || 'day',
          unit_cost: unitCost,
          total: total,
          source_type: sourceType,
          source_reference: sanitize.text(equipmentItem.source_reference) || null,
          source_ticket_id: equipmentItem.source_ticket_id || null,
          sort_order: equipmentItem.sort_order || 0
        })
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  async updateCOREquipmentItem(itemId, updates) {
    if (isSupabaseConfigured) {
      const updateData = { ...updates }
      if (updates.quantity !== undefined || updates.unit_cost !== undefined) {
        const { data: current } = await supabase
          .from('change_order_equipment')
          .select('quantity, unit_cost')
          .eq('id', itemId)
          .single()

        const qty = updates.quantity ?? current?.quantity ?? 1
        const cost = updates.unit_cost ?? current?.unit_cost ?? 0
        updateData.total = Math.round(qty * cost)
      }

      const { data, error } = await supabase
        .from('change_order_equipment')
        .update(updateData)
        .eq('id', itemId)
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  async deleteCOREquipmentItem(itemId) {
    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('change_order_equipment')
        .delete()
        .eq('id', itemId)
      if (error) throw error
    }
  },

  // ============================================
  // COR Line Items - Subcontractors
  // ============================================

  async addCORSubcontractorItem(corId, subItem) {
    if (isSupabaseConfigured) {
      const total = Math.round((Number(subItem.quantity) || 1) * (Number(subItem.unit_cost) || 0))

      const { data, error } = await supabase
        .from('change_order_subcontractors')
        .insert({
          change_order_id: corId,
          description: sanitize.text(subItem.description),
          quantity: subItem.quantity || 1,
          unit: sanitize.text(subItem.unit) || 'lump sum',
          unit_cost: subItem.unit_cost || 0,
          total: total,
          source_type: subItem.source_type || 'custom',
          source_reference: sanitize.text(subItem.source_reference) || null,
          sort_order: subItem.sort_order || 0
        })
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  async updateCORSubcontractorItem(itemId, updates) {
    if (isSupabaseConfigured) {
      const updateData = { ...updates }
      if (updates.quantity !== undefined || updates.unit_cost !== undefined) {
        const { data: current } = await supabase
          .from('change_order_subcontractors')
          .select('quantity, unit_cost')
          .eq('id', itemId)
          .single()

        const qty = updates.quantity ?? current?.quantity ?? 1
        const cost = updates.unit_cost ?? current?.unit_cost ?? 0
        updateData.total = Math.round(qty * cost)
      }

      const { data, error } = await supabase
        .from('change_order_subcontractors')
        .update(updateData)
        .eq('id', itemId)
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  async deleteCORSubcontractorItem(itemId) {
    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('change_order_subcontractors')
        .delete()
        .eq('id', itemId)
      if (error) throw error
    }
  },

  // ============================================
  // Bulk Line Item Operations
  // ============================================

  async addBulkLaborItems(corId, laborItems) {
    if (isSupabaseConfigured && laborItems.length > 0) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      const items = laborItems.map((item, index) => {
        const regularTotal = Math.round((parseFloat(item.regular_hours) || 0) * (parseInt(item.regular_rate) || 0))
        const overtimeTotal = Math.round((parseFloat(item.overtime_hours) || 0) * (parseInt(item.overtime_rate) || 0))
        return {
          change_order_id: corId,
          labor_class: sanitize.text(item.labor_class),
          wage_type: item.wage_type || 'standard',
          regular_hours: item.regular_hours || 0,
          overtime_hours: item.overtime_hours || 0,
          regular_rate: item.regular_rate || 0,
          overtime_rate: item.overtime_rate || 0,
          regular_total: regularTotal,
          overtime_total: overtimeTotal,
          total: regularTotal + overtimeTotal,
          sort_order: item.sort_order ?? index,
          source_ticket_id: item.source_ticket_id || null
        }
      })

      const { data, error } = await client
        .from('change_order_labor')
        .insert(items)
        .select()
      if (error) throw error
      return data
    }
    return []
  },

  async addBulkMaterialItems(corId, materialItems) {
    if (isSupabaseConfigured && materialItems.length > 0) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      // Allowed source_type values for materials
      const allowedSourceTypes = ['backup_sheet', 'invoice', 'mobilization', 'custom', 'field_ticket', 'rental']

      const items = materialItems.map((item, index) => {
        const sourceType = allowedSourceTypes.includes(item.source_type) ? item.source_type : 'custom'
        const unitCost = Math.round(Number(item.unit_cost) || 0)
        const quantity = Number(item.quantity) || 1

        return {
          change_order_id: corId,
          description: sanitize.text(item.description) || '',
          quantity: quantity,
          unit: sanitize.text(item.unit) || 'each',
          unit_cost: unitCost,
          total: Math.round(quantity * unitCost),
          source_type: sourceType,
          source_reference: sanitize.text(item.source_reference) || null,
          source_ticket_id: item.source_ticket_id || null,
          sort_order: item.sort_order ?? index
        }
      })

      const { data, error } = await client
        .from('change_order_materials')
        .insert(items)
        .select()
      if (error) throw error
      return data
    }
    return []
  },

  async addBulkEquipmentItems(corId, equipmentItems) {
    if (isSupabaseConfigured && equipmentItems.length > 0) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      // Allowed source_type values for equipment
      const allowedSourceTypes = ['backup_sheet', 'invoice', 'custom', 'field_ticket', 'rental']

      const items = equipmentItems.map((item, index) => {
        const sourceType = allowedSourceTypes.includes(item.source_type) ? item.source_type : 'custom'
        const unitCost = Math.round(Number(item.unit_cost) || 0)
        const quantity = Number(item.quantity) || 1

        return {
          change_order_id: corId,
          description: sanitize.text(item.description) || '',
          quantity: quantity,
          unit: sanitize.text(item.unit) || 'day',
          unit_cost: unitCost,
          total: Math.round(quantity * unitCost),
          source_type: sourceType,
          source_reference: sanitize.text(item.source_reference) || null,
          source_ticket_id: item.source_ticket_id || null,
          sort_order: item.sort_order ?? index
        }
      })

      const { data, error } = await client
        .from('change_order_equipment')
        .insert(items)
        .select()
      if (error) throw error
      return data
    }
    return []
  },

  async addBulkSubcontractorItems(corId, subItems) {
    if (isSupabaseConfigured && subItems.length > 0) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      // Build items - requires migration_complete_fixes.sql for company_name column
      const items = subItems.map((item, index) => {
        const quantity = Number(item.quantity) || 1
        const unitCost = Math.round(Number(item.unit_cost) || Number(item.total) || Number(item.amount) || 0)
        const total = Math.round(quantity * unitCost)

        return {
          change_order_id: corId,
          company_name: item.company_name || '',
          description: item.description || '',
          quantity,
          unit: item.unit || 'lump sum',
          unit_cost: unitCost,
          total,
          source_type: item.source_type || 'invoice',
          source_reference: item.source_reference || null,
          sort_order: item.sort_order ?? index
        }
      })

      const { data, error } = await client
        .from('change_order_subcontractors')
        .insert(items)
        .select()
      if (error) throw error
      return data
    }
    return []
  },

  // Clear all line items for a COR (used when replacing items during update)
  async clearCORLineItems(corId) {
    if (!isSupabaseConfigured) return

    const client = getClient()
    if (!client) {
      throw new Error('Database client not available')
    }

    try {
      // Delete all line items for this COR in parallel
      const results = await Promise.all([
        client.from('change_order_labor').delete().eq('change_order_id', corId),
        client.from('change_order_materials').delete().eq('change_order_id', corId),
        client.from('change_order_equipment').delete().eq('change_order_id', corId),
        client.from('change_order_subcontractors').delete().eq('change_order_id', corId)
      ])

      // Check for any errors
      for (const result of results) {
        if (result.error) {
          throw result.error
        }
      }
    } catch (error) {
      console.error('Error clearing COR line items:', error)
      throw error
    }
  },

  // Save all line items for a COR (clears existing and adds new)
  async saveCORLineItems(corId, { laborItems, materialItems, equipmentItems, subcontractorItems }) {
    if (isSupabaseConfigured) {
      // Clear existing line items first
      await this.clearCORLineItems(corId)

      // Add new line items - use allSettled to attempt all inserts even if one fails
      const promises = await Promise.allSettled([
        laborItems?.length > 0 ? this.addBulkLaborItems(corId, laborItems) : [],
        materialItems?.length > 0 ? this.addBulkMaterialItems(corId, materialItems) : [],
        equipmentItems?.length > 0 ? this.addBulkEquipmentItems(corId, equipmentItems) : [],
        subcontractorItems?.length > 0 ? this.addBulkSubcontractorItems(corId, subcontractorItems) : []
      ])

      // Check for any failures and throw with details
      const failures = promises
        .map((p, i) => ({ result: p, category: ['labor', 'materials', 'equipment', 'subcontractors'][i] }))
        .filter(p => p.result.status === 'rejected')

      if (failures.length > 0) {
        const failedCategories = failures.map(f => f.category).join(', ')
        const firstError = failures[0].result.reason
        throw new Error(`Failed to save line items for: ${failedCategories}. ${firstError?.message || firstError}`)
      }

      return {
        labor: promises[0].value,
        materials: promises[1].value,
        equipment: promises[2].value,
        subcontractors: promises[3].value
      }
    }
    return null
  },

  // ============================================
  // Ticket-COR Associations (Atomic Operations)
  // ============================================

  async assignTicketToCOR(ticketId, corId) {
    if (isSupabaseConfigured) {
      // Use atomic database function to ensure both junction table and FK stay in sync
      const { error } = await supabase.rpc('assign_ticket_to_cor', {
        p_ticket_id: ticketId,
        p_cor_id: corId
      })
      if (error) {
        observe.error('database', { message: error.message, operation: 'assignTicketToCOR', extra: { ticketId, corId } })
        throw error
      }
      return { ticket_id: ticketId, change_order_id: corId }
    }
    return null
  },

  // Mark a ticket association as imported (without running the actual import)
  // Used when CORForm saves line items client-side and then links tickets
  async markTicketAssociationImported(ticketId, corId) {
    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('change_order_ticket_associations')
        .update({
          data_imported: true,
          imported_at: new Date().toISOString(),
          import_status: 'completed',
          import_failed_at: null,
          import_error: null
        })
        .eq('change_order_id', corId)
        .eq('ticket_id', ticketId)
      if (error) {
        console.warn('Failed to mark ticket association as imported:', error)
      }
    }
  },

  async unassignTicketFromCOR(ticketId, corId) {
    if (isSupabaseConfigured) {
      // Use atomic database function to ensure both junction table and FK stay in sync
      const { error } = await supabase.rpc('unassign_ticket_from_cor', {
        p_ticket_id: ticketId,
        p_cor_id: corId
      })
      if (error) {
        observe.error('database', { message: error.message, operation: 'unassignTicketFromCOR', extra: { ticketId, corId } })
        throw error
      }
    }
  },

  // Check for data integrity issues between dual associations
  async checkTicketCORIntegrity() {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase.rpc('check_ticket_cor_integrity')
      if (error) throw error
      return data || []
    }
    return []
  },

  // Fix any existing data integrity issues
  async fixTicketCORIntegrity() {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase.rpc('fix_ticket_cor_integrity')
      if (error) throw error
      return data
    }
    return 0
  },

  async getTicketsForCOR(corId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('change_order_ticket_associations')
        .select(`
          *,
          t_and_m_tickets (
            *,
            t_and_m_workers (*),
            t_and_m_items (
              *,
              materials_equipment (name, unit, cost_per_unit, category)
            )
          )
        `)
        .eq('change_order_id', corId)
      if (error) throw error
      return data
    }
    return []
  },

  async getUnassignedTickets(projectId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('t_and_m_tickets')
        .select(`
          *,
          t_and_m_workers (*),
          t_and_m_items (
            *,
            materials_equipment (name, unit, cost_per_unit, category)
          )
        `)
        .eq('project_id', projectId)
        .is('assigned_cor_id', null)
        .order('work_date', { ascending: false })
      if (error) throw error
      return data
    }
    return []
  },

  async importTicketDataToCOR(ticketId, corId, companyId, workType, jobType) {
    if (isSupabaseConfigured) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      // Pricing a ticket into COR cost lines is office work: a field (PIN)
      // session may not read labor rates or write COR lines. The ticket is
      // already linked to the COR; its lines are imported when the office
      // opens the COR (CORDetail imports every association not yet imported).
      if (client !== supabase) {
        observe.activity('cor_import_left_for_office', { ticket_id: ticketId, cor_id: corId })
        return { laborItems: [], materialItems: [], equipmentItems: [], skipped: true, leftForOffice: true }
      }

      // Guard: Check if this ticket's data was already imported to prevent duplicates
      // This handles the case where a previous import succeeded but the status update failed
      const { data: assoc, error: assocError } = await client
        .from('change_order_ticket_associations')
        .select('data_imported, import_status')
        .eq('change_order_id', corId)
        .eq('ticket_id', ticketId)
        .single()
      if (!assocError && assoc?.data_imported && assoc?.import_status === 'completed') {
        observe.activity('cor_import_skipped_already_imported', { ticket_id: ticketId, cor_id: corId })
        return { laborItems: [], materialItems: [], equipmentItems: [], skipped: true }
      }

      // Also check if line items from this ticket already exist (partial import recovery)
      const { data: existingLabor } = await client
        .from('change_order_labor')
        .select('id')
        .eq('change_order_id', corId)
        .eq('source_ticket_id', ticketId)
        .limit(1)
      if (existingLabor?.length > 0) {
        // Line items exist from a partial import — use reimport to clean up and redo
        observe.activity('cor_import_recovering_partial', { ticket_id: ticketId, cor_id: corId })
        return this.reimportTicketDataToCOR(ticketId, corId, companyId, workType, jobType)
      }

      // 1. Get ticket with workers (including labor class names) and items
      const { data: ticket, error: ticketError } = await client
        .from('t_and_m_tickets')
        .select(`
          *,
          t_and_m_workers (*, labor_classes (id, name)),
          t_and_m_items (
            *,
            materials_equipment (name, unit, cost_per_unit, category)
          )
        `)
        .eq('id', ticketId)
        .single()
      if (ticketError) throw ticketError

      // 2. Build labor items from workers
      const workers = ticket.t_and_m_workers || []
      const effectiveWorkType = workType || 'demolition'
      const effectiveJobType = jobType || 'standard'
      let laborItems = []

      // Split workers into those with labor_class_id (new system) and those without (legacy)
      const classWorkers = workers.filter(w => w.labor_class_id)
      const legacyWorkers = workers.filter(w => !w.labor_class_id)

      // NEW SYSTEM: Group workers by labor_class_id and fetch rates from labor_class_rates
      if (classWorkers.length > 0) {
        const laborByClass = {}
        classWorkers.forEach(worker => {
          const classId = worker.labor_class_id
          if (!laborByClass[classId]) {
            laborByClass[classId] = {
              name: worker.labor_classes?.name || worker.role || 'Unknown',
              regular_hours: 0,
              overtime_hours: 0
            }
          }
          laborByClass[classId].regular_hours += parseFloat(worker.hours) || 0
          laborByClass[classId].overtime_hours += parseFloat(worker.overtime_hours) || 0
        })

        const classIds = Object.keys(laborByClass)
        // Fetch every rate row for these classes and resolve the best match in
        // JS. The Pricing screen stores rates under work_type 'labor' and
        // job_type 'standard' | 'prevailing', which never equals a project's
        // 'demolition' / 'prevailing_wage' keys, so an exact SQL match returned
        // nothing and every imported hour was priced at $0.
        const { data: classRates, error: classRatesError } = await client
          .from('labor_class_rates')
          .select('labor_class_id, work_type, job_type, regular_rate, overtime_rate')
          .in('labor_class_id', classIds)
        if (classRatesError) throw classRatesError

        const rowsByClass = {}
        classRates?.forEach(r => {
          if (!rowsByClass[r.labor_class_id]) rowsByClass[r.labor_class_id] = []
          rowsByClass[r.labor_class_id].push(r)
        })
        const classRateLookup = {}
        Object.entries(rowsByClass).forEach(([classId, rows]) => {
          const resolved = resolveClassRate(rows, { workType: effectiveWorkType, jobType: effectiveJobType })
          if (resolved) classRateLookup[classId] = resolved
        })

        laborItems = Object.entries(laborByClass).map(([classId, data]) => {
          const rate = classRateLookup[classId] || { regular_rate: 0, overtime_rate: 0 }
          const regRate = Math.round((parseFloat(rate.regular_rate) || 0) * 100)
          const otRate = Math.round((parseFloat(rate.overtime_rate) || 0) * 100)
          return {
            labor_class: data.name,
            wage_type: normalizeJobType(effectiveJobType),
            regular_hours: data.regular_hours,
            overtime_hours: data.overtime_hours,
            regular_rate: regRate,
            overtime_rate: otRate,
            source_ticket_id: ticketId
          }
        })
      }

      // LEGACY SYSTEM: Workers without labor_class_id use role-based lookup
      if (legacyWorkers.length > 0) {
        const { data: rates, error: ratesError } = await client
          .from('labor_rates')
          .select('*')
          .eq('company_id', companyId)
          .eq('work_type', effectiveWorkType)
          .in('job_type', [...new Set([effectiveJobType, normalizeJobType(effectiveJobType)])])
        if (ratesError) throw ratesError

        const rateLookup = {}
        rates?.forEach(rate => {
          rateLookup[rate.role.toLowerCase()] = rate
        })

        const laborByRole = {}
        legacyWorkers.forEach(worker => {
          const role = (worker.role || 'laborer').toLowerCase()
          if (!laborByRole[role]) {
            laborByRole[role] = { regular_hours: 0, overtime_hours: 0 }
          }
          laborByRole[role].regular_hours += parseFloat(worker.hours) || 0
          laborByRole[role].overtime_hours += parseFloat(worker.overtime_hours) || 0
        })

        const legacyItems = Object.entries(laborByRole).map(([role, hours]) => {
          const rate = rateLookup[role] || { regular_rate: 0, overtime_rate: 0 }
          const regRate = Math.round((parseFloat(rate.regular_rate) || 0) * 100)
          const otRate = Math.round((parseFloat(rate.overtime_rate) || 0) * 100)
          return {
            labor_class: role.charAt(0).toUpperCase() + role.slice(1),
            wage_type: normalizeJobType(effectiveJobType),
            regular_hours: hours.regular_hours,
            overtime_hours: hours.overtime_hours,
            regular_rate: regRate,
            overtime_rate: otRate,
            source_ticket_id: ticketId
          }
        })
        laborItems = laborItems.concat(legacyItems)
      }

      if (laborItems.length > 0) {
        await this.addBulkLaborItems(corId, laborItems)
      }

      // 5. Get materials/equipment from t_and_m_items
      const materialItems = []
      const equipmentItems = []

      ticket.t_and_m_items?.forEach(item => {
        const name = item.custom_name || item.materials_equipment?.name || 'Unknown Item'
        const category = item.custom_category || item.materials_equipment?.category || 'Other'
        const unit = item.materials_equipment?.unit || 'each'
        // Convert dollar cost to cents
        const unitCost = Math.round((parseFloat(item.materials_equipment?.cost_per_unit) || 0) * 100)

        const lineItem = {
          description: name,
          quantity: item.quantity || 1,
          unit: unit,
          unit_cost: unitCost,
          source_type: 'backup_sheet',
          source_ticket_id: ticketId
        }

        if (category === 'Equipment') {
          equipmentItems.push(lineItem)
        } else {
          materialItems.push(lineItem)
        }
      })

      if (materialItems.length > 0) {
        await this.addBulkMaterialItems(corId, materialItems)
      }
      if (equipmentItems.length > 0) {
        await this.addBulkEquipmentItems(corId, equipmentItems)
      }

      // 6. Mark association as data_imported and import_status completed
      const { error: updateError } = await client
        .from('change_order_ticket_associations')
        .update({
          data_imported: true,
          imported_at: new Date().toISOString(),
          import_status: 'completed',
          import_failed_at: null,
          import_error: null
        })
        .eq('change_order_id', corId)
        .eq('ticket_id', ticketId)
      if (updateError) throw updateError

      observe.activity('cor_import_success', { ticket_id: ticketId, cor_id: corId, labor_count: laborItems.length, material_count: materialItems.length, equipment_count: equipmentItems.length })
      return { laborItems, materialItems, equipmentItems }
    }
    return null
  },

  async reimportTicketDataToCOR(ticketId, corId, companyId, workType, jobType) {
    if (isSupabaseConfigured) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      // Delete existing line items from this ticket (parallel for performance)
      const deleteResults = await Promise.all([
        client.from('change_order_labor').delete().eq('change_order_id', corId).eq('source_ticket_id', ticketId),
        client.from('change_order_materials').delete().eq('change_order_id', corId).eq('source_ticket_id', ticketId),
        client.from('change_order_equipment').delete().eq('change_order_id', corId).eq('source_ticket_id', ticketId)
      ])

      // Check for delete errors before re-importing
      for (const result of deleteResults) {
        if (result.error) throw result.error
      }

      // Re-import fresh data
      return this.importTicketDataToCOR(ticketId, corId, companyId, workType, jobType)
    }
    return null
  },

  // Mark a ticket import as failed (for retry tracking)
  async markImportFailed(ticketId, corId, errorMessage = 'Import failed') {
    if (isSupabaseConfigured) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      const { error } = await client
        .from('change_order_ticket_associations')
        .update({
          import_status: 'failed',
          import_failed_at: new Date().toISOString(),
          import_error: errorMessage
        })
        .eq('change_order_id', corId)
        .eq('ticket_id', ticketId)
      if (error) {
        observe.error('database', { message: error.message, operation: 'markImportFailed', extra: { ticketId, corId } })
        throw error
      }
      observe.error('cor_import_failed', { ticket_id: ticketId, cor_id: corId, error: errorMessage })
    }
  },

  // Get tickets with failed imports for a project (for retry UI)
  async getTicketsNeedingImport(projectId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('t_and_m_tickets')
        .select(`
          id,
          work_date,
          ce_pco_number,
          assigned_cor_id,
          change_order_ticket_associations!inner (
            change_order_id,
            import_status,
            import_failed_at,
            import_error
          )
        `)
        .eq('project_id', projectId)
        .eq('change_order_ticket_associations.import_status', 'failed')
      if (error) throw error
      return data || []
    }
    return []
  },

  // Get import status for a specific ticket-COR association
  async getTicketImportStatus(ticketId, corId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('change_order_ticket_associations')
        .select('import_status, import_failed_at, import_error, data_imported')
        .eq('ticket_id', ticketId)
        .eq('change_order_id', corId)
        .single()
      if (error && error.code !== 'PGRST116') throw error // PGRST116 = no rows
      return data
    }
    return null
  },

  // ============================================
  // COR Calculations
  // ============================================

  async recalculateCOR(corId) {
    if (isSupabaseConfigured) {
      const { error } = await supabase.rpc('recalculate_cor_totals', { cor_id: corId })
      if (error) throw error

      // Return updated COR
      return this.getCORById(corId)
    }
    return null
  },

  async updateCORMarkupPercentages(corId, percentages) {
    if (isSupabaseConfigured) {
      const updates = {}
      if (percentages.labor !== undefined) updates.labor_markup_percent = percentages.labor
      if (percentages.materials !== undefined) updates.materials_markup_percent = percentages.materials
      if (percentages.equipment !== undefined) updates.equipment_markup_percent = percentages.equipment
      if (percentages.subcontractors !== undefined) updates.subcontractors_markup_percent = percentages.subcontractors

      const { data, error } = await supabase
        .from('change_orders')
        .update(updates)
        .eq('id', corId)
        .select()
        .single()
      if (error) throw error

      // Trigger recalculation happens via database trigger
      return data
    }
    return null
  },

  async updateCORFeePercentages(corId, percentages) {
    if (isSupabaseConfigured) {
      const updates = {}
      if (percentages.liabilityInsurance !== undefined) updates.liability_insurance_percent = percentages.liabilityInsurance
      if (percentages.bond !== undefined) updates.bond_percent = percentages.bond
      if (percentages.licenseFee !== undefined) updates.license_fee_percent = percentages.licenseFee

      const { data, error } = await supabase
        .from('change_orders')
        .update(updates)
        .eq('id', corId)
        .select()
        .single()
      if (error) throw error

      // Trigger recalculation happens via database trigger
      return data
    }
    return null
  },

  // ============================================
  // COR Status & Workflow
  // ============================================

  async submitCORForApproval(corId, submittedBy = null) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('change_orders')
        .update({
          status: 'pending_approval',
          submitted_at: new Date().toISOString(),
          submitted_by: submittedBy || null,
          // Increment revision on resubmission after rejection
          revision_number: supabase.rpc ? undefined : undefined // handled by DB trigger
        })
        .eq('id', corId)
        .in('status', ['draft', 'rejected'])
        .select()
        .single()
      if (error) throw error

      // Log the status change
      await this._logCORStatusChange(corId, 'pending_approval', submittedBy, 'Submitted for approval')

      return data
    }
    return null
  },

  async approveCOR(corId, userId) {
    if (isSupabaseConfigured) {
      // Resolve the approver identity from the session when the caller did
      // not pass one. Without this the guard below is skippable by any UI
      // that forgets the argument (see updateChangeOrderStatus).
      if (!userId) {
        const { data: authData } = await supabase.auth.getUser()
        userId = authData?.user?.id || null
      }
      if (!userId) {
        throw new Error('An authenticated user is required to approve a COR')
      }

      // Separation of duties: prevent self-approval
      // The person who submitted should not be the same person who approves
      const { data: cor, error: fetchError } = await supabase
        .from('change_orders')
        .select('submitted_by, created_by')
        .eq('id', corId)
        .single()
      if (fetchError) throw fetchError

      if (userId === cor.submitted_by || userId === cor.created_by) {
        throw new Error('Separation of duties: COR cannot be approved by the person who created or submitted it. A different authorized user must approve.')
      }

      const { data, error } = await supabase
        .from('change_orders')
        .update({
          status: 'approved',
          approved_by: userId,
          approved_at: new Date().toISOString(),
          // Clear any previous rejection
          rejection_reason: null
        })
        .eq('id', corId)
        .in('status', ['pending_approval'])
        .select()
        .single()
      if (error) throw error

      // Log the status change
      await this._logCORStatusChange(corId, 'approved', userId, 'Approved')

      return data
    }
    return null
  },

  async rejectCOR(corId, reason = null, rejectedBy = null) {
    if (isSupabaseConfigured) {
      if (!rejectedBy) {
        const { data: authData } = await supabase.auth.getUser()
        rejectedBy = authData?.user?.id || null
      }
      const { data, error } = await supabase
        .from('change_orders')
        .update({
          status: 'rejected',
          rejection_reason: reason,
          rejected_at: new Date().toISOString(),
          // Clear any previous approval
          approved_by: null,
          approved_at: null
        })
        .eq('id', corId)
        .in('status', ['pending_approval'])
        .select()
        .single()
      if (error) throw error

      // Log the status change with rejection reason
      await this._logCORStatusChange(corId, 'rejected', rejectedBy, reason || 'Rejected')

      return data
    }
    return null
  },

  async markCORAsBilled(corId, userId = null) {
    if (isSupabaseConfigured) {
      if (!userId) {
        const { data: authData } = await supabase.auth.getUser()
        userId = authData?.user?.id || null
      }
      const { data, error } = await supabase
        .from('change_orders')
        .update({
          status: 'billed',
          billed_at: new Date().toISOString()
        })
        .eq('id', corId)
        .in('status', ['approved'])
        .select()
        .single()
      if (error) throw error

      await this._logCORStatusChange(corId, 'billed', userId, 'Marked as billed')

      return data
    }
    return null
  },

  async closeCOR(corId, userId = null) {
    if (isSupabaseConfigured) {
      if (!userId) {
        const { data: authData } = await supabase.auth.getUser()
        userId = authData?.user?.id || null
      }
      const { data, error } = await supabase
        .from('change_orders')
        .update({
          status: 'closed',
          closed_at: new Date().toISOString()
        })
        .eq('id', corId)
        .in('status', ['billed'])
        .select()
        .single()
      if (error) throw error

      await this._logCORStatusChange(corId, 'closed', userId, 'Closed')

      return data
    }
    return null
  },

  async saveCORSignature(corId, signatureData, signerName) {
    if (isSupabaseConfigured) {
      // The "Get GC Signature" button is offered on pending and approved
      // CORs, so both must be signable. A GC signature on a pending COR is
      // the approval; stamp approved_at so aging reports stay honest.
      const { data: current, error: currentError } = await supabase
        .from('change_orders')
        .select('id, status, approved_at')
        .eq('id', corId)
        .single()
      if (currentError) throw currentError
      if (!['pending_approval', 'approved'].includes(current?.status)) {
        throw new Error(`COR cannot be signed while ${current?.status || 'unknown'}`)
      }

      const updates = {
        gc_signature_data: signatureData,
        gc_signature_name: signerName,
        gc_signature_date: new Date().toISOString(),
        status: 'approved' // Auto-approve when signed
      }
      if (!current.approved_at) updates.approved_at = updates.gc_signature_date

      const { data, error } = await supabase
        .from('change_orders')
        .update(updates)
        .eq('id', corId)
        .in('status', ['pending_approval', 'approved'])
        .select()
        .single()
      if (error) throw error
      if (current.status !== 'approved') {
        await this._logCORStatusChange(corId, 'approved', null, 'GC signature captured in person')
      }
      return data
    }
    return null
  },

  // ============================================
  // COR Stats & Analytics
  // ============================================

  async getCORStats(projectId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('change_orders')
        .select('status, cor_total')
        .eq('project_id', projectId)

      if (error) throw error

      const stats = {
        total_cors: data.length,
        draft_count: 0,
        pending_count: 0,
        approved_count: 0,
        rejected_count: 0,
        billed_count: 0,
        total_approved_value: 0,
        total_pending_value: 0,
        total_billed_value: 0
      }

      data.forEach(cor => {
        // cor_total is stored in cents; convert to dollars for consumers
        const corValueDollars = (cor.cor_total || 0) / 100
        switch (cor.status) {
          case 'draft':
            stats.draft_count++
            break
          case 'pending_approval':
            stats.pending_count++
            stats.total_pending_value += corValueDollars
            break
          case 'approved':
            stats.approved_count++
            stats.total_approved_value += corValueDollars
            break
          case 'rejected':
            stats.rejected_count++
            break
          case 'billed':
          case 'closed':
            stats.billed_count++
            stats.total_billed_value += corValueDollars
            break
        }
      })

      return stats
    }
    return {
      total_cors: 0,
      draft_count: 0,
      pending_count: 0,
      approved_count: 0,
      rejected_count: 0,
      billed_count: 0,
      total_approved_value: 0,
      total_pending_value: 0,
      total_billed_value: 0
    }
  },

  // Subscribe to COR updates for a project
  subscribeToCORs(projectId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`change_orders:${projectId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'change_orders', filter: `project_id=eq.${projectId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // Subscribe to T&M ticket associations for a specific COR
  // Fires when tickets are added to or removed from a COR
  subscribeToCorTickets(corId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`cor-tickets:${corId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'change_order_ticket_associations', filter: `change_order_id=eq.${corId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // ============================================
  // COR Log Functions
  // ============================================

  // Get COR Log entries with joined COR data for a project
  async getCORLog(projectId) {
    if (isSupabaseConfigured) {
      // Direct query with join to avoid RPC type issues
      const { data, error } = await supabase
        .from('cor_log_entries')
        .select(`
          id,
          log_number,
          date_sent_to_client,
          ce_number,
          comments,
          created_at,
          updated_at,
          change_order:change_orders (
            id,
            cor_number,
            title,
            cor_total,
            status,
            created_at,
            approved_at,
            approved_by
          )
        `)
        .eq('project_id', projectId)
        .order('log_number', { ascending: true })

      if (error) {
        console.error('Error fetching COR log:', error)
        throw error
      }

      // Transform to match expected format
      return (data || []).map(row => ({
        id: row.id,
        logNumber: row.log_number,
        dateSentToClient: row.date_sent_to_client,
        ceNumber: row.ce_number,
        comments: row.comments,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        changeOrder: {
          id: row.change_order?.id,
          corNumber: row.change_order?.cor_number,
          title: row.change_order?.title,
          corTotal: row.change_order?.cor_total,
          status: row.change_order?.status,
          createdAt: row.change_order?.created_at,
          approvedAt: row.change_order?.approved_at,
          approvedBy: row.change_order?.approved_by
        }
      }))
    }
    return []
  },

  // Update user-editable COR Log entry fields
  async updateCORLogEntry(entryId, updates) {
    if (isSupabaseConfigured) {
      const updateData = {
        updated_at: new Date().toISOString()
      }

      // Only include fields that are provided
      if (updates.dateSentToClient !== undefined) {
        updateData.date_sent_to_client = updates.dateSentToClient || null
      }
      if (updates.ceNumber !== undefined) {
        updateData.ce_number = updates.ceNumber || null
      }
      if (updates.comments !== undefined) {
        updateData.comments = updates.comments || null
      }

      const { data, error } = await supabase
        .from('cor_log_entries')
        .update(updateData)
        .eq('id', entryId)
        .select()
        .single()

      if (error) {
        console.error('Error updating COR log entry:', error)
        throw error
      }

      return data
    }
    return null
  },

  // Update change order status (with valid transition enforcement).
  //
  // Transitions that carry an approval/rejection/billing decision MUST go
  // through `approveCOR`, `rejectCOR`, `markCORAsBilled`, or `closeCOR` so
  // that the separation-of-duties check runs, the approver/rejecter/biller
  // identity is stamped, and the status change is written to the audit log.
  // Allowing them here let a submitter self-approve their own COR straight
  // from the CORLog UI, leaving no `approved_by` and no _cor_status_log row.
  async updateChangeOrderStatus(changeOrderId, status) {
    if (isSupabaseConfigured) {
      // Enforce valid status values and transitions
      const VALID_TRANSITIONS = {
        draft: ['pending_approval'],
        pending_approval: ['draft'],
        approved: ['draft'],
        rejected: ['draft', 'pending_approval'],
        billed: [],
        closed: []
      }
      const VALID_STATUSES = Object.keys(VALID_TRANSITIONS)
      if (!VALID_STATUSES.includes(status)) {
        throw new Error(`Invalid status: ${status}`)
      }

      const DEDICATED_HELPERS = {
        approved: 'approveCOR',
        rejected: 'rejectCOR',
        billed: 'markCORAsBilled',
        closed: 'closeCOR'
      }
      if (DEDICATED_HELPERS[status]) {
        throw new Error(
          `Use ${DEDICATED_HELPERS[status]}() to transition to '${status}'; ` +
          `updateChangeOrderStatus cannot stamp approver identity or write the audit log.`
        )
      }

      // Determine which current statuses can transition to the target status
      const allowedFromStatuses = VALID_STATUSES.filter(
        s => VALID_TRANSITIONS[s].includes(status)
      )
      if (allowedFromStatuses.length === 0) {
        throw new Error(`No valid transition to status: ${status}`)
      }

      const { data, error } = await supabase
        .from('change_orders')
        .update({
          status: status,
          updated_at: new Date().toISOString()
        })
        .eq('id', changeOrderId)
        .in('status', allowedFromStatuses)
        .select()
        .single()

      if (error) {
        console.error('Error updating change order status:', error)
        throw error
      }

      return data
    }
    return null
  },

  // Subscribe to COR log changes for a project
  subscribeToCORLog(projectId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`cor-log:${projectId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'cor_log_entries', filter: `project_id=eq.${projectId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // Subscribe to document changes for a project
  // Fires when documents are uploaded, updated, or archived
  subscribeToDocuments(projectId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`documents:${projectId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'documents', filter: `project_id=eq.${projectId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // Subscribe to document folder changes for a project
  subscribeToDocumentFolders(projectId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`document_folders:${projectId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'document_folders', filter: `project_id=eq.${projectId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // Subscribe to materials/equipment changes for a company
  subscribeToMaterialsEquipment(companyId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`materials_equipment:${companyId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'materials_equipment', filter: `company_id=eq.${companyId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // Subscribe to labor rate changes for a company
  subscribeToLaborRates(companyId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`labor_rates:${companyId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'labor_rates', filter: `company_id=eq.${companyId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // Subscribe to project-level changes (name, dates, budget, etc.)
  subscribeToProject(projectId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`project:${projectId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'projects', filter: `id=eq.${projectId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // Subscribe to invoice changes for a project
  // Fires when invoices are created, updated (status changes), or deleted
  subscribeToInvoices(projectId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`invoices:${projectId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'invoices', filter: `project_id=eq.${projectId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // Subscribe to project cost changes for a project
  // Fires when custom costs are added, updated, or deleted
  subscribeToProjectCosts(projectId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`project_costs:${projectId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'project_costs', filter: `project_id=eq.${projectId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // Subscribe to punch list item changes for a project
  // Fires when items are created, updated (status changes), or deleted
  subscribeToPunchList(projectId, callback) {
    if (isSupabaseConfigured) {
      return supabase
        .channel(`punch_list:${projectId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'punch_list_items', filter: `project_id=eq.${projectId}` },
          callback
        )
        .subscribe()
    }
    return null
  },

  // ============================================
  // Signature Workflow Functions
  // ============================================

  // Create a signature request for a document (COR or T&M) through the
  // create_signature_request RPC (20261104_signature_public_rpcs.sql).
  // The server authorizes office membership or the field session
  // (x-field-session header on the field client), derives company_id from
  // the project, checks the document belongs to it, mints the token and
  // stamps created_by = auth.uid(). companyId/createdBy stay in the JS
  // signature for existing callers but are no longer sent. When
  // recipient = { email, name } is given, a DB trigger queues the
  // signing email (email_outbox). Returns the new signature_requests row.
  async createSignatureRequest(documentType, documentId, _companyId, projectId, _createdBy = null, expiresAt = null, recipient = null) {
    if (isSupabaseConfigured) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      const recipientEmail = typeof recipient?.email === 'string' ? recipient.email.trim() : ''
      const recipientName = typeof recipient?.name === 'string' ? recipient.name.trim() : ''

      const { data, error } = await client.rpc('create_signature_request', {
        p_document_type: documentType,
        p_document_id: documentId,
        p_project_id: projectId,
        p_expires_at: expiresAt || null,
        p_recipient_email: recipientEmail || null,
        p_recipient_name: recipientEmail ? (recipientName || null) : null
      })
      if (error) throw error
      return data
    }
    return null
  },

  // Ask the server to email the signing link again. The BEFORE UPDATE
  // guard throttles to one send/resend per 5 minutes and raises
  // 'Please wait a few minutes before resending'; the error is thrown
  // unchanged so the UI can show error.message verbatim.
  // Returns the updated signature_requests row.
  async resendSignatureRequest(requestId) {
    if (isSupabaseConfigured) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      const { data, error } = await client.rpc('resend_signature_request', {
        p_request_id: requestId
      })
      if (error) throw error
      return data
    }
    return null
  },

  // Get signature request by token (for public signing page).
  // Routed through the public_get_signature_request_by_token RPC
  // so the DB enforces the token rather than relying on the caller
  // to filter. Anon no longer has direct SELECT on these tables —
  // see supabase/migrations/20260423_signature_tenant_isolation.sql
  // and 20261105_public_signing_rpcs.sql. A time-expired row comes
  // back as { status: 'expired', document_type } with no id; an
  // unknown token is null. View counting now happens inside
  // public_get_document_for_signing.
  async getSignatureRequestByToken(token) {
    if (isSupabaseConfigured) {
      const client = getSigningClient(token) || getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      const { data, error } = await client
        .rpc('public_get_signature_request_by_token', { p_token: token })
      if (error) throw error
      return data
    }
    return null
  },

  // Get all signature requests for a document, with their signatures and
  // email_outbox rows (delivery status for the modal). Until
  // 20261104_transactional_email.sql is applied the email_outbox embed
  // fails with PGRST200 (no relationship); fall back to the plain select.
  // TODO(next release): drop the fallback once the migration is everywhere.
  async getSignatureRequestsForDocument(documentType, documentId) {
    if (isSupabaseConfigured) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      const runSelect = (columns) => client
        .from('signature_requests')
        .select(columns)
        .eq('document_type', documentType)
        .eq('document_id', documentId)
        .order('created_at', { ascending: false })

      let { data, error } = await runSelect(
        '*, signatures (*), email_outbox (id, status, attempts, sent_at, last_error, created_at)'
      )
      if (error?.code === 'PGRST200') {
        ({ data, error } = await runSelect('*, signatures (*)'))
      }
      if (error) throw error
      return data || []
    }
    return []
  },

  // Add a signature via the public signing link.
  // One token-gated RPC (public_add_signature) does the signatures
  // insert, mirrors the gc_*/client_* columns onto the document,
  // advances its status, writes the COR audit row and completes the
  // request in a single transaction. signed_at and ip_address are set
  // server-side. Errors carry a stable token in error.message:
  // signing_link_invalid, signing_link_revoked, signing_already_signed,
  // signing_link_expired, signing_invalid_payload.
  // Returns { signature, document_status, request_status }.
  async addSignature(token, slot, signatureData) {
    if (isSupabaseConfigured) {
      const client = getSigningClient(token) || getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      const { data, error } = await client.rpc('public_add_signature', {
        p_token: token,
        p_slot: slot,
        p_signature: {
          signature: signatureData?.signature,
          signerName: signatureData?.signerName,
          signerTitle: signatureData?.signerTitle || null,
          signerCompany: signatureData?.signerCompany || null,
          signedAt: signatureData?.signedAt || new Date().toISOString(),
          userAgent: signatureData?.userAgent || null
        }
      })
      if (error) throw error
      return data
    }
    return null
  },

  // ============================================
  // Void, client comments, client portal
  // (20261111_cor_tracking_and_client_portal.sql). Until that migration is
  // applied these report "not available" instead of failing loudly.
  // ============================================

  // Void a COR with a reason. Refusals carry the database's message.
  async voidCOR(corId, reason) {
    if (!isSupabaseConfigured) return null
    const { data, error } = await supabase.rpc('void_change_order', { p_cor_id: corId, p_reason: reason })
    if (error) throw featureError(error)
    return data
  },

  // Comment thread on a COR for the office. null = feature not available.
  async getCORComments(corId) {
    if (!isSupabaseConfigured) return null
    const { data, error } = await supabase
      .from('cor_client_comments')
      .select('id, author_side, author_name, body, revision_number, created_at')
      .eq('change_order_id', corId)
      .order('created_at', { ascending: true })
    if (error) return null
    return data || []
  },

  async addCORComment(corId, body) {
    if (!isSupabaseConfigured) return null
    const { data, error } = await supabase.rpc('add_cor_comment', { p_cor_id: corId, p_body: body })
    if (error) throw featureError(error)
    return data
  },

  // Client side, by signing link. null = feature not available.
  async getCORCommentsByToken(token) {
    if (!isSupabaseConfigured) return null
    const client = getSigningClient(token) || getClient()
    if (!client) return null
    const { data, error } = await client.rpc('public_get_cor_comments', { p_token: token })
    if (error) return null
    return data || []
  },

  // The client returns a COR for changes instead of signing it. Errors carry
  // a stable token: signing_link_*, signing_invalid_payload, cor_not_awaiting_client.
  async requestCORChanges(token, comment, authorName) {
    if (!isSupabaseConfigured) return null
    const client = getSigningClient(token) || getClient()
    if (!client) throw new Error('Database client not available')
    const { data, error } = await client.rpc('public_request_cor_changes', {
      p_token: token, p_comment: comment, p_author_name: authorName
    })
    if (error) throw featureError(error)
    return data
  },

  // Client portal grants for a project. null = feature not available.
  async getClientPortalAccess(projectId) {
    if (!isSupabaseConfigured) return null
    const { data, error } = await supabase
      .from('client_portal_access')
      .select('id, contact_name, contact_email, access_token, expires_at, revoked_at, created_at, last_viewed_at, view_count')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
    if (error) return null
    return data || []
  },

  async grantClientPortalAccess(projectId, { name, email, expiresAt }) {
    if (!isSupabaseConfigured) return null
    const { data, error } = await supabase.rpc('grant_client_portal_access', {
      p_project_id: projectId,
      p_contact_name: name,
      p_contact_email: email || null,
      p_expires_at: expiresAt || null
    })
    if (error) throw featureError(error)
    return data
  },

  async revokeClientPortalAccess(accessId) {
    if (!isSupabaseConfigured) return null
    const { data, error } = await supabase.rpc('revoke_client_portal_access', { p_access_id: accessId })
    if (error) throw featureError(error)
    return data
  },

  // The client's view. Errors carry portal_link_invalid / _revoked / _expired.
  async getClientPortal(token) {
    if (!isSupabaseConfigured) return null
    const client = getClient() || supabase
    const { data, error } = await client.rpc('public_client_portal', { p_token: token })
    if (error) throw featureError(error)
    return data
  },

  // Returns a signing link token for one COR in the portal (null when the
  // COR has no detail to open: returned or voided).
  async openClientPortalCOR(token, corId) {
    if (!isSupabaseConfigured) return null
    const client = getClient() || supabase
    const { data, error } = await client.rpc('public_client_portal_open_cor', { p_token: token, p_cor_id: corId })
    if (error) throw featureError(error)
    return data
  },

  // Revoke a signature request
  async revokeSignatureRequest(requestId) {
    if (isSupabaseConfigured) {
      const client = getClient()
      if (!client) {
        throw new Error('Database client not available')
      }

      const { data, error } = await client
        .from('signature_requests')
        .update({ status: 'revoked' })
        .eq('id', requestId)
        .select()
        .single()
      if (error) throw error
      return data
    }
    return null
  },

  // Get document data for the signature page (COR or T&M with project
  // info) through the token-gated public_get_document_for_signing RPC.
  // The server resolves document_type/document_id from the token and
  // returns an explicit key allowlist: a T&M ticket carries
  // t_and_m_workers / t_and_m_items / projects.companies; a COR carries
  // its line-item tables, projects.companies and backup_tickets (every
  // T&M ticket assigned to it, same shape as the ticket projection).
  // `photos` entries are raw storage paths — resolve them with the
  // signing client (db.resolvePhotoUrls(paths, getSigningClient(token))).
  // Returns null for an unknown, revoked or expired token, or when the
  // document row is gone.
  async getDocumentForSigning(token) {
    if (!isSupabaseConfigured) return null

    const client = getSigningClient(token) || getClient()
    if (!client) {
      throw new Error('Database client not available')
    }

    const { data, error } = await client
      .rpc('public_get_document_for_signing', { p_token: token })
    if (error) throw error
    return data || null
  },

  // ============================================
  // Project Costs (Custom Cost Contributors)
  // ============================================

  // Get all custom costs for a project
  async getProjectCosts(projectId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('project_costs')
        .select('*')
        .eq('project_id', projectId)
        .order('cost_date', { ascending: false })
      if (error) {
        console.error('Error fetching project costs:', error)
        return []
      }
      return data || []
    }
    // Demo mode
    const localData = getLocalData()
    return (localData.projectCosts || [])
      .filter(c => c.project_id === projectId)
      .sort((a, b) => new Date(b.cost_date) - new Date(a.cost_date))
  },

  // Add a new custom cost
  async addProjectCost(projectId, companyId, costData) {
    const cost = {
      project_id: projectId,
      company_id: companyId,
      category: costData.category,
      description: costData.description,
      amount: parseFloat(costData.amount),
      cost_date: costData.cost_date || new Date().toISOString().split('T')[0],
      notes: costData.notes || null,
      created_by: costData.created_by || null
    }

    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('project_costs')
        .insert(cost)
        .select()
        .single()
      if (error) {
        console.error('Error adding project cost:', error)
        throw error
      }
      return data
    }
    // Demo mode
    const localData = getLocalData()
    if (!localData.projectCosts) localData.projectCosts = []
    const newCost = {
      ...cost,
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }
    localData.projectCosts.push(newCost)
    setLocalData(localData)
    return newCost
  },

  // Update an existing cost
  async updateProjectCost(costId, costData) {
    const updates = {
      category: costData.category,
      description: costData.description,
      amount: parseFloat(costData.amount),
      cost_date: costData.cost_date,
      notes: costData.notes || null,
      updated_at: new Date().toISOString()
    }

    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('project_costs')
        .update(updates)
        .eq('id', costId)
        .select()
        .single()
      if (error) {
        console.error('Error updating project cost:', error)
        throw error
      }
      return data
    }
    // Demo mode
    const localData = getLocalData()
    if (!localData.projectCosts) return null
    const index = localData.projectCosts.findIndex(c => c.id === costId)
    if (index === -1) return null
    localData.projectCosts[index] = { ...localData.projectCosts[index], ...updates }
    setLocalData(localData)
    return localData.projectCosts[index]
  },

  // Delete a cost
  async deleteProjectCost(costId) {
    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('project_costs')
        .delete()
        .eq('id', costId)
      if (error) {
        console.error('Error deleting project cost:', error)
        throw error
      }
      return true
    }
    // Demo mode
    const localData = getLocalData()
    if (!localData.projectCosts) return true
    localData.projectCosts = localData.projectCosts.filter(c => c.id !== costId)
    setLocalData(localData)
    return true
  },

  // Get costs summary aggregated by category
  async getProjectCostsSummary(projectId) {
    const costs = await this.getProjectCosts(projectId)

    const byCategory = {}
    let totalCost = 0

    costs.forEach(cost => {
      const amount = parseFloat(cost.amount) || 0
      totalCost += amount

      if (!byCategory[cost.category]) {
        byCategory[cost.category] = {
          category: cost.category,
          total: 0,
          count: 0,
          items: []
        }
      }
      byCategory[cost.category].total += amount
      byCategory[cost.category].count++
      byCategory[cost.category].items.push(cost)
    })

    // Calculate percentages
    Object.values(byCategory).forEach(cat => {
      cat.percentage = totalCost > 0 ? (cat.total / totalCost) * 100 : 0
    })

    return {
      totalCost,
      byCategory,
      itemCount: costs.length
    }
  },

  // ============================================
  // Invoices
  // ============================================

  // Get next invoice number for a company
  async getNextInvoiceNumber(companyId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase.rpc('get_next_invoice_number', {
        p_company_id: companyId
      })
      if (error) {
        console.error('Error getting next invoice number:', error)
        // Fallback: generate locally
        return this._generateLocalInvoiceNumber(companyId)
      }
      return data
    }
    return this._generateLocalInvoiceNumber(companyId)
  },

  async _generateLocalInvoiceNumber(companyId) {
    const invoices = await this.getCompanyInvoices(companyId)
    const maxNum = invoices.reduce((max, inv) => {
      const match = inv.invoice_number?.match(/^INV-(\d+)$/)
      if (match) {
        const num = parseInt(match[1], 10)
        return num > max ? num : max
      }
      return max
    }, 0)
    return `INV-${String(maxNum + 1).padStart(4, '0')}`
  },

  // Get billable items for a project (approved CORs and T&M not yet billed)
  async getBillableItems(projectId) {
    if (isSupabaseConfigured) {
      // Get approved CORs that haven't been billed
      const { data: cors, error: corsError } = await supabase
        .from('change_orders')
        .select('id, cor_number, title, cor_total, status, approved_at')
        .eq('project_id', projectId)
        .eq('status', 'approved')
        .order('cor_number', { ascending: true })

      if (corsError) {
        console.error('Error fetching billable CORs:', corsError)
      }

      // Get approved T&M tickets with client signature that haven't been billed.
      // A ticket on a COR bills through that COR, never on its own, so the
      // same work cannot be invoiced twice.
      const { data: tickets, error: ticketsError } = await supabase
        .from('t_and_m_tickets')
        .select('id, work_date, ce_pco_number, change_order_value, status, client_signature_date, gc_signature_date')
        .eq('project_id', projectId)
        .eq('status', 'approved')
        .is('assigned_cor_id', null)
        .or('client_signature_data.not.is.null,gc_signature_data.not.is.null')
        .order('work_date', { ascending: true })

      if (ticketsError) {
        console.error('Error fetching billable T&M tickets:', ticketsError)
      }

      return {
        cors: cors || [],
        tickets: tickets || []
      }
    }
    // Demo mode
    return { cors: [], tickets: [] }
  },

  // Get all invoices for a project
  async getProjectInvoices(projectId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('invoices')
        .select(`
          *,
          invoice_items (*)
        `)
        .eq('project_id', projectId)
        .order('invoice_date', { ascending: false })

      if (error) {
        console.error('Error fetching project invoices:', error)
        throw error
      }
      return data || []
    }
    // Demo mode
    const localData = getLocalData()
    return (localData.invoices || []).filter(i => i.project_id === projectId)
  },

  // Get all invoices for a company
  async getCompanyInvoices(companyId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('invoices')
        .select('*')
        .eq('company_id', companyId)
        .order('invoice_date', { ascending: false })

      if (error) {
        console.error('Error fetching company invoices:', error)
        throw error
      }
      return data || []
    }
    // Demo mode
    const localData = getLocalData()
    return (localData.invoices || []).filter(i => i.company_id === companyId)
  },

  // Create a new invoice with line items
  async createInvoice(invoice, items) {
    if (isSupabaseConfigured) {
      // Start by creating the invoice
      const { data: invoiceData, error: invoiceError } = await supabase
        .from('invoices')
        .insert({
          project_id: invoice.project_id,
          company_id: invoice.company_id,
          invoice_number: invoice.invoice_number,
          invoice_date: invoice.invoice_date,
          due_date: invoice.due_date,
          status: invoice.status || 'draft',
          retention_percent: invoice.retention_percent || 0,
          bill_to_name: invoice.bill_to_name,
          bill_to_address: invoice.bill_to_address,
          bill_to_contact: invoice.bill_to_contact,
          notes: invoice.notes,
          terms: invoice.terms || 'Net 30',
          created_by: invoice.created_by
        })
        .select()
        .single()

      if (invoiceError) {
        console.error('Error creating invoice:', invoiceError)
        throw invoiceError
      }

      // Now add line items
      if (items && items.length > 0) {
        const itemsToInsert = items.map((item, index) => ({
          invoice_id: invoiceData.id,
          item_type: item.item_type,
          reference_id: item.reference_id,
          reference_number: item.reference_number,
          description: item.description,
          amount: item.amount,
          sort_order: index
        }))

        const { error: itemsError } = await supabase
          .from('invoice_items')
          .insert(itemsToInsert)

        if (itemsError) {
          console.error('Error creating invoice items:', itemsError)
          // Delete the invoice if items failed
          await supabase.from('invoices').delete().eq('id', invoiceData.id)
          throw itemsError
        }
      }

      // Fetch the complete invoice with items
      return this.getInvoice(invoiceData.id)
    }
    // Demo mode
    const localData = getLocalData()
    if (!localData.invoices) localData.invoices = []
    const newInvoice = {
      ...invoice,
      id: generateTempId(),
      created_at: new Date().toISOString(),
      invoice_items: items || []
    }
    localData.invoices.push(newInvoice)
    setLocalData(localData)
    return newInvoice
  },

  // Get a single invoice by ID
  async getInvoice(invoiceId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('invoices')
        .select(`
          *,
          invoice_items (*)
        `)
        .eq('id', invoiceId)
        .single()

      if (error) {
        console.error('Error fetching invoice:', error)
        throw error
      }
      return data
    }
    // Demo mode
    const localData = getLocalData()
    return (localData.invoices || []).find(i => i.id === invoiceId)
  },

  // Update invoice
  async updateInvoice(invoiceId, updates) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('invoices')
        .update(updates)
        .eq('id', invoiceId)
        .select()
        .single()

      if (error) {
        console.error('Error updating invoice:', error)
        throw error
      }
      return data
    }
    // Demo mode
    const localData = getLocalData()
    const index = (localData.invoices || []).findIndex(i => i.id === invoiceId)
    if (index >= 0) {
      localData.invoices[index] = { ...localData.invoices[index], ...updates }
      setLocalData(localData)
      return localData.invoices[index]
    }
    return null
  },

  // Mark invoice as sent
  async markInvoiceSent(invoiceId) {
    return this.updateInvoice(invoiceId, {
      status: 'sent',
      sent_at: new Date().toISOString()
    })
  },

  // Record payment on invoice
  async recordInvoicePayment(invoiceId, paymentAmount) {
    const invoice = await this.getInvoice(invoiceId)
    if (!invoice) throw new Error('Invoice not found')

    const newAmountPaid = (invoice.amount_paid || 0) + paymentAmount
    const isPaidInFull = newAmountPaid >= invoice.total

    return this.updateInvoice(invoiceId, {
      amount_paid: newAmountPaid,
      status: isPaidInFull ? 'paid' : 'partial',
      paid_at: isPaidInFull ? new Date().toISOString() : null
    })
  },

  // Delete invoice (only draft invoices)
  async deleteInvoice(invoiceId) {
    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from('invoices')
        .delete()
        .eq('id', invoiceId)
        .eq('status', 'draft') // RLS also enforces this

      if (error) {
        console.error('Error deleting invoice:', error)
        throw error
      }
      return true
    }
    // Demo mode
    const localData = getLocalData()
    localData.invoices = (localData.invoices || []).filter(i => i.id !== invoiceId)
    setLocalData(localData)
    return true
  },

  // Mark CORs and T&M tickets as billed after creating invoice
  async markItemsBilled(corIds = [], tmIds = []) {
    if (isSupabaseConfigured) {
      // Update CORs to 'billed' status
      if (corIds.length > 0) {
        const { error: corsError } = await supabase
          .from('change_orders')
          .update({ status: 'billed' })
          .in('id', corIds)

        if (corsError) {
          console.error('Error marking CORs as billed:', corsError)
        }
      }

      // Update T&M tickets to 'billed' status
      if (tmIds.length > 0) {
        const { error: tmError } = await supabase
          .from('t_and_m_tickets')
          .update({ status: 'billed' })
          .in('id', tmIds)

        if (tmError) {
          console.error('Error marking T&M tickets as billed:', tmError)
        }
      }
    }
  },

  // ============================================
  // COR Audit Trail
  // ============================================

  // Internal: Log a COR status change for audit trail
  // This creates a permanent record of every status transition
  async _logCORStatusChange(corId, newStatus, userId = null, notes = null) {
    if (isSupabaseConfigured) {
      try {
        await supabase
          .from('cor_status_history')
          .insert({
            change_order_id: corId,
            status: newStatus,
            changed_by: userId || null,
            notes: notes || null,
            changed_at: new Date().toISOString()
          })
      } catch (e) {
        // Audit logging should never block the main operation
        // Log the failure but don't throw — the status change already succeeded
        observe.error('cor_audit_log_failed', {
          cor_id: corId,
          status: newStatus,
          error: e.message
        })
      }
    }
  },

  // Get the full status change history for a COR (for audit/dispute resolution)
  async getCORStatusHistory(corId) {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('cor_status_history')
        .select('*')
        .eq('change_order_id', corId)
        .order('changed_at', { ascending: true })
      if (error) throw error
      return data || []
    }
    return []
  },
}
