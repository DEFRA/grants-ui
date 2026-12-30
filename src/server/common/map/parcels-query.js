import Joi from 'joi'
import { COMPOUND_PARCEL_ID_PATTERN } from '~/src/shared/format-parcel.js'

const ACTION_CODE_MAX_LENGTH = 50

export const parcelsQuery = {
  query: Joi.object({
    enabledLandActions: Joi.array()
      .items(Joi.string().trim().min(1).max(ACTION_CODE_MAX_LENGTH))
      .single()
      .max(100)
      .default([])
  })
}

export const parcelBboxParams = {
  params: Joi.object({
    parcelId: Joi.string().pattern(COMPOUND_PARCEL_ID_PATTERN).required()
  })
}
