"""Módulo de scrapers extensibles para portales inmobiliarios y fiduciarias de RD."""

from scrapers.base import PortalInmobiliarioScraper
from scrapers.drlistings import DRListingsScraper
from scrapers.fiduciaria_popular import FiduciariaBaseScraper, FiduciariaPopularScraper

__all__ = [
    "PortalInmobiliarioScraper",
    "DRListingsScraper",
    "FiduciariaBaseScraper",
    "FiduciariaPopularScraper",
]
