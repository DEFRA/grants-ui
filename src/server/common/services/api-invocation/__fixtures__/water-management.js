/**
 * The water-management score results page config from the ticket, used across the api-invocation tests.
 */
export const SCORE_STATE_KEYS = [
  'totalScore',
  'sectorScore',
  'scarcityScore',
  'collaborationScore',
  'planningAbstractionScore'
]

export const scoreDerivedState = () => ({
  stateKeys: [...SCORE_STATE_KEYS],
  calculationInputs: [
    'sectorsIrrigated',
    'projectLocated__easting',
    'projectLocated__northing',
    'businessesUsingWater',
    'havePlanningPermission',
    'haveAbstractionLicence'
  ],
  requiresAcknowledgement: true
})

export const scoreApiInvocation = () => ({
  method: 'GET',
  service: {
    cdpService: 'grants-scoring-api',
    baseUrlEnv: 'SCORING_SERVICE_URL'
  },
  path: '/scoring/water-management',
  auth: {
    strategy: 'aws-sts',
    audience: 'grants-scoring-api'
  },
  query: {
    sectorsIrrigated: 'sectorsIrrigated',
    easting: 'projectLocated__easting',
    northing: 'projectLocated__northing',
    businessesUsingWater: 'businessesUsingWater',
    planning: 'havePlanningPermission',
    abstraction: 'haveAbstractionLicence'
  },
  response: {
    totalScore: 'totalScore',
    sectorScore: 'sectorScore',
    scarcityScore: 'scarcityScore',
    collaborationScore: 'collaborationScore',
    planningAbstractionScore: 'planningAbstractionScore'
  }
})

export const scoreState = () => ({
  sectorsIrrigated: ['Soft & Cane Fruit'],
  projectLocated__easting: '286394',
  projectLocated__northing: '286394',
  businessesUsingWater: 'FIVE_OR_MORE',
  havePlanningPermission: 'NN',
  haveAbstractionLicence: 'NN'
})

export const scoreResponse = () => ({
  totalScore: 80,
  sectorScore: 25,
  scarcityScore: 40,
  collaborationScore: 10,
  planningAbstractionScore: 5
})
