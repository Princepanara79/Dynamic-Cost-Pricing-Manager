const { ValidationError } = require('./validation');

const parsePagination = (query = {}, { defaultLimit = 25, maxLimit = 100 } = {}) => {
  const hasPage = query.page !== undefined && query.page !== '';
  const hasLimit = query.limit !== undefined && query.limit !== '';
  const isPaginated = hasPage || hasLimit;

  let page = 1;
  if (hasPage) {
    page = Number(query.page);
    if (!Number.isInteger(page) || page <= 0) {
      throw new ValidationError('Invalid page: must be a positive integer');
    }
  }

  let limit = defaultLimit;
  if (hasLimit) {
    limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new ValidationError('Invalid limit: must be a positive integer');
    }
    if (limit > maxLimit) {
      limit = maxLimit;
    }
  }

  return {
    isPaginated,
    page,
    limit,
    skip: (page - 1) * limit,
    take: limit
  };
};

const buildPaginatedResponse = (data, totalRecords, page, limit) => {
  const totalPages = Math.ceil(totalRecords / limit);
  return {
    data,
    pagination: {
      page,
      limit,
      totalRecords,
      totalPages,
      hasNextPage: page < totalPages,
      hasPreviousPage: page > 1
    }
  };
};

module.exports = {
  parsePagination,
  buildPaginatedResponse
};
